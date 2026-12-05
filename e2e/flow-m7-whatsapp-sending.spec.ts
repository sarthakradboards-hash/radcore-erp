// RAD-202 (M7-07; ADR-013 §1, §6, RC-184): automatic WhatsApp sending over the production path, against the fake outside world
// (no real WhatsApp, ADR-013 §9). A queued template message is sent by the worker and goes sent, delivered, read as signed
// status webhooks arrive; a timeout shows unknown with both buttons, never "not sent"; an opted-out number is refused; a
// rejected template shows WhatsApp's code. Synthetic numbers and secrets made for the run. Chromium only: it writes shared rows.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import pg from 'pg';
import { createSecrets } from '../packages/lib-platform/src/secrets.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { WHATSAPP_APP_SECRET } from './whatsapp-secret.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toLowerCase();
const API = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 3101}`;
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const LOG = join(tmpdir(), `radcore-fake-outside-${process.env['E2E_API_PORT'] ?? '3101'}.log`);
const APP_SECRET = WHATSAPP_APP_SECRET;
const localKey = (): string => /^SECRETS_LOCAL_KEY=(.+)$/m.exec(readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8'))?.[1] ?? '';
// Four numbers that end differently, so each row on the screen is found by the last four digits it shows.
const number = (end: string) => `+919${String(randomBytes(3).readUIntBE(0, 3) % 100_000).padStart(5, '0')}${end}`;
const NAMES = { ok: `e2e_ok_${R}`, timeout: `e2e_timeout_${R}`, reject: `e2e_reject_${R}` };
const TEMPLATE: Record<string, string> = {};
let seeded: APIRequestContext;
let adminContext: BrowserContext;

async function asSuperuser<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: SEED_URL });
  await db.connect();
  try {
    await db.query('begin');
    await db.query("select set_config('app.principal', 'system:e2e-seed', true)");
    const result = await work(db);
    await db.query('commit');
    return result;
  } finally {
    await db.end();
  }
}
const secret = async (name: string, value: string) => {
  const secrets = createSecrets({ kmsKeyId: null, localKey: localKey() });
  const ciphertext = await secrets.encrypt(value, { table: 'integration_secrets', column: 'ciphertext', rowId: name });
  await asSuperuser((db) => db.query(`insert into radcore.integration_secrets (name, ciphertext, key_id) values ($1, $2, $3)
    on conflict (name) do update set ciphertext = excluded.ciphertext, key_id = excluded.key_id`, [name, ciphertext, secrets.keyId]));
};
/** A signed webhook, as WhatsApp sends one. */
const hook = (value: object) => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: randomUUID(), changes: [{ field: 'messages',
    value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550783881', phone_number_id: '106540352242922' }, ...value } }] }] });
  return fetch(`${API}/hooks/whatsapp`, { method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}` } });
};
const messageOf = (phone: string) => asSuperuser(async (db) => (await db.query<{ id: string; status: string; provider_id: string | null; error_code: string | null }>(
  'select id, status, provider_id, error_code from radcore.outbound_messages where phone = $1 order by created_at desc limit 1', [phone])).rows[0] ?? null);
async function queue(template: string, phone: string) {
  return seeded.post('/api/messages/test', { data: { templateId: TEMPLATE[template], phone, params: ['Asha'] }, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
}
/** The message's row on the screen: the templates table has rows too, so it is found by its template and the number's last four digits. */
const rowOf = (page: Page, template: string, phone: string) => page.getByRole('row').filter({ hasText: template }).filter({ hasText: `••••${phone.slice(-4)}` });
const calls = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter((l) => l !== '') : [])
  .map((l) => JSON.parse(l) as { url: string; body: string | null }).filter((c) => c.url.includes('graph.facebook.com') && c.url.endsWith('/messages'));

test.beforeAll(async ({ browser, baseURL }) => {
  adminContext = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  seeded = adminContext.request;
  await secret('crm.whatsapp_app_secret', APP_SECRET);
  await secret('crm.whatsapp_access_token', `e2e-token-${randomBytes(12).toString('hex')}`);
  await asSuperuser(async (db) => {
    await db.query("insert into radcore.settings (key, value) values ('crm.whatsapp_phone_number_id', to_jsonb('106540352242922'::text)) on conflict (key) do update set value = excluded.value");
    for (const [key, name] of Object.entries(NAMES)) {
      TEMPLATE[key] = (await db.query<{ id: string }>("insert into radcore.message_templates (name, language, params, approval) values ($1, 'en', 1, 'approved') returning id", [name])).rows[0]!.id;
    }
  });
});

test.afterAll(async () => { await adminContext?.close(); });

test('a message goes sent, delivered and read as WhatsApp says, and the screen follows', async ({ page }) => {
  const phone = number('1111');
  expect((await queue('ok', phone)).status()).toBe(200);
  await expect.poll(async () => (await messageOf(phone))?.status, { timeout: 60_000 }).toBe('sent');
  const m = (await messageOf(phone))!;
  // The call the worker made names the template and the number, and nothing else of the customer.
  expect(calls().some((c) => c.body?.includes(NAMES.ok) === true && c.body.includes(phone.slice(1)))).toBe(true);
  await page.goto('/admin/whatsapp');
  await expect(page.getByRole('heading', { level: 1, name: 'WhatsApp messages' })).toBeVisible();
  await expectAccessible(page);
  const row = rowOf(page, NAMES.ok, phone);
  await expect(row).toContainText('Sent');
  const status = (s: string) => hook({ statuses: [{ id: m.provider_id, status: s, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: phone.slice(1) }] });
  expect((await status('delivered')).status).toBe(200);
  await expect(row).toContainText('Delivered', { timeout: 60_000 });
  expect((await status('read')).status).toBe(200);
  await expect(row).toContainText('Read', { timeout: 60_000 });
});

test('a timeout shows unknown with both buttons, and Send again asks first', async ({ page }) => {
  const phone = number('2222');
  expect((await queue('timeout', phone)).status()).toBe(200);
  await expect.poll(async () => (await messageOf(phone))?.status, { timeout: 60_000 }).toBe('unknown');
  await page.goto('/admin/whatsapp');
  const row = rowOf(page, NAMES.timeout, phone);
  await expect(row).toContainText('Unknown: it may have gone');
  await row.getByRole('button', { name: /^Actions for the message to/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Send again' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Mark as sent' })).toBeVisible();
  // Sending again may send the customer a second copy: it is asked, and nothing is sent until it is said yes.
  const before = calls().length;
  await page.getByRole('menuitem', { name: 'Send again' }).click();
  await expect(page.getByRole('dialog', { name: 'Send this message again?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: /^(Cancel|Close)$/ }).first().click();
  expect(calls().length).toBe(before);
  // Saying yes sends it once more (the fake times out again), and focus goes to the heading, not the page body.
  await row.getByRole('button', { name: /^Actions for the message to/ }).click();
  await page.getByRole('menuitem', { name: 'Send again' }).click();
  await page.getByRole('dialog', { name: 'Send this message again?' }).getByRole('button', { name: 'Send again' }).click();
  await expect.poll(() => calls().length, { timeout: 60_000 }).toBe(before + 1);
  await expect(page.getByRole('heading', { level: 1, name: 'WhatsApp messages' })).toBeFocused();
  await expect(row).toContainText('Unknown: it may have gone', { timeout: 60_000 });
  await row.getByRole('button', { name: /^Actions for the message to/ }).click();
  await page.getByRole('menuitem', { name: 'Mark as sent' }).click();
  await expect(row).toContainText('Sent', { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'WhatsApp messages' })).toBeFocused();
});

test('an opted-out number is refused, and a rejected template shows WhatsApp’s code', async ({ page }) => {
  const out = number('3333');
  // The customer writes STOP; the worker records it.
  expect((await hook({ contacts: [{ profile: { name: 'E2E' }, wa_id: out.slice(1) }], messages: [{ from: out.slice(1), id: `wamid.E2E${R}stop`, timestamp: String(Math.floor(Date.now() / 1000)),
    type: 'text', text: { body: 'STOP' } }] })).status).toBe(200);
  await expect.poll(() => asSuperuser(async (db) => (await db.query('select 1 from radcore.message_optouts where phone = $1 and opted_out_at is not null', [out])).rowCount),
    { timeout: 60_000, intervals: [2_000] }).toBe(1);
  const refused = await queue('ok', out);
  expect(await refused.json()).toMatchObject({ code: 'opted_out' });
  expect(await messageOf(out)).toBeNull();

  const phone = number('4444');
  expect((await queue('reject', phone)).status()).toBe(200);
  await expect.poll(async () => (await messageOf(phone))?.status, { timeout: 60_000 }).toBe('failed');
  await page.goto('/admin/whatsapp');
  const row = rowOf(page, NAMES.reject, phone);
  await expect(row).toContainText('Failed');
  await expect(row).toContainText('132001');
  // A failed message is final: no buttons to send it again.
  await expect(row.getByRole('button')).toHaveCount(0);
});
