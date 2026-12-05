// The integrations screen (RAD-196, ADR-013 §9) over the production path: a signed synthetic WhatsApp fixture posted twice
// is stored and shown once, a signed fixture of the wrong shape is refused with its reason, and a stuck delivery is sent
// again from the screen. Fixtures are signed here at run time with a test secret stored the way the owner's script
// stores one; nothing real is used. Chromium only: it writes shared rows.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createSecrets } from '../packages/lib-platform/src/secrets.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { WHATSAPP_APP_SECRET } from './whatsapp-secret.ts';

test.use({ storageState: stateFor('admin') });

const API = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 3101}`;
const SEED_DATABASE_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const SOURCE = 'POST /hooks/whatsapp';
const SECRET_NAME = 'crm.whatsapp_app_secret';
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../packages/lib-integrations/fixtures/whatsapp/messages.basic.json', import.meta.url)), 'utf8')) as
  { entry: { id: string }[] };

/** The api's own local secrets key, from the root .env that `npm run dev:env` wrote, as the servers read it. */
const localKey = (): string => /^SECRETS_LOCAL_KEY=(.+)$/m.exec(readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8'))?.[1] ?? '';

async function asSuperuser<T>(work: (db: pg.Client) => Promise<T>, backdated = false): Promise<T> {
  const db = new pg.Client({ connectionString: SEED_DATABASE_URL });
  await db.connect();
  try {
    await db.query('begin');
    await db.query("select set_config('app.principal', 'system:e2e-seed', true)");
    // The stamp trigger sets created_at to now(); a delivery that has waited an hour needs it off.
    if (backdated) await db.query('set local session_replication_role = replica');
    const result = await work(db);
    await db.query('commit');
    return result;
  } finally {
    await db.end();
  }
}

test('a replayed delivery shows once, a bad one is refused with its reason, and a stuck one is sent again from the screen', async ({ page }) => {
  // A test secret for this run, encrypted for its place as the app reads it.
  const secret = WHATSAPP_APP_SECRET;
  const secrets = createSecrets({ kmsKeyId: null, localKey: localKey() });
  const ciphertext = await secrets.encrypt(secret, { table: 'integration_secrets', column: 'ciphertext', rowId: SECRET_NAME });
  await asSuperuser((db) => db.query(`insert into radcore.integration_secrets (name, ciphertext, key_id) values ($1, $2, $3)
    on conflict (name) do update set ciphertext = excluded.ciphertext, key_id = excluded.key_id`, [SECRET_NAME, ciphertext, secrets.keyId]));
  const post = (body: string) => fetch(`${API}/hooks/whatsapp`, { method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } });
  const count = (body: string) => asSuperuser(async (db) => Number((await db.query<{ n: string }>(
    'select count(*) as n from radcore.webhook_deliveries where body_sha256 = $1', [createHash('sha256').update(body).digest('hex')])).rows[0]?.n));

  // The fixture, made new for this run (a delivery is kept and refused as a repeat forever), posted twice.
  const good = JSON.stringify({ ...fixture, entry: fixture.entry.map((e) => ({ ...e, id: randomUUID() })) });
  expect([(await post(good)).status, (await post(good)).status]).toEqual([200, 200]);
  expect(await count(good)).toBe(1);

  // A signed body of the wrong shape: the parser refuses it, once.
  const bad = JSON.stringify({ object: 'whatsapp_business_account', note: randomUUID() });
  expect((await post(bad)).status).toBe(200);

  // One that never ran: stored an hour ago, its job lost on the way.
  const stuckBody = JSON.stringify({ ...fixture, entry: fixture.entry.map((e) => ({ ...e, id: randomUUID() })) });
  const stuckId = await asSuperuser(async (db) => (await db.query<{ id: string }>(
    `insert into radcore.webhook_deliveries (source, delivery_id, body_sha256, payload, created_at)
     values ($1, $2, $3, $4, now() - interval '1 hour') returning id`,
    [SOURCE, randomUUID(), createHash('sha256').update(stuckBody).digest('hex'), stuckBody])).rows[0]?.id, true);

  // The worker takes each delivery from the queue: wait for the bad one to be settled before the screen is read.
  await expect.poll(() => asSuperuser(async (db) => (await db.query<{ outcome: string | null }>(
    'select outcome from radcore.webhook_deliveries where body_sha256 = $1', [createHash('sha256').update(bad).digest('hex')])).rows[0]?.outcome ?? null),
  { timeout: 60_000 }).toBe('refused');

  await page.goto('/admin/integrations');
  await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible();
  await expectAccessible(page);
  const sources = page.getByRole('table', { name: 'Integrations' });
  await expect(sources.getByRole('row').filter({ hasText: 'WhatsApp' })).toContainText('Set');

  // The bad one shows as refused, with the parser's reason and never its body.
  await page.getByRole('button', { name: 'Refused', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Refused' }).filter({ hasText: 'shape expected' }).first()).toBeVisible();

  // The stuck one is sent again from the screen, and the worker finishes it.
  await page.getByRole('button', { name: 'Stuck', exact: true }).click();
  await page.getByRole('button', { name: /^Send again: WhatsApp delivery of / }).first().click();
  await expect(page.getByRole('status').filter({ hasText: 'Delivery sent again' })).toBeVisible();
  await expect.poll(() => asSuperuser(async (db) => (await db.query<{ outcome: string | null }>(
    'select outcome from radcore.webhook_deliveries where id = $1', [stuckId])).rows[0]?.outcome ?? null), { timeout: 60_000 }).not.toBeNull();
});
