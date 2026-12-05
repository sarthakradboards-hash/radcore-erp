// RAD-202 (M7-07; RC-184, RC-211) on a real PostgreSQL, against a fake Cloud API: a template message is queued (refused for an
// unapproved template, an opted-out number or a person past their daily limit), sent by the job in three steps, and moved
// forward by WhatsApp's status webhooks. A timeout is unknown, never "not sent"; a refusal is failed with its code; the stuck
// watch turns a message left sending into unknown; unknown is sent again or marked sent. No outside call is made.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { whatsappMessage, whatsappSendJob, whatsappTemplatesSyncJob } from '@radcore/lib-crm';
import {
  createOutbound, createSecrets, loadConfig, markSent, messagesOf, queueMessage, recordOptOut, resendMessage, storeSecret,
  watchStuckMessages, type Ctx, type Principal, type Transport, type WebhookDelivery,
} from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import type { OpenJob } from '../packages/lib-platform/src/jobs.ts';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ APP_ENV: 'ci', NODE_ENV: 'test', DATABASE_URL: url ?? '' }), 'api');
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const STAFF: Principal = { kind: 'system', name: 'test-staff', permissions: ['integrations:manage'] };
const tag = () => randomBytes(4).toString('hex');
const mobile = () => `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
const TOKEN = 'a-test-token-'.repeat(2);
const PHONE_ID = '106540352242922';

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the WhatsApp send tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('WhatsApp automatic sending', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const owner = createDatabase(su);
  afterAll(async () => { await pool.end(); await su.end(); });
  // Tests run in a shuffled order: the connection is set up before any of them.
  beforeAll(async () => {
    await sql("insert into radcore.settings (key, value) values ('crm.whatsapp_phone_number_id', to_jsonb($1::text)) on conflict (key) do update set value = excluded.value", [PHONE_ID]);
    await storeSecret(asOwner, createSecrets(config().secrets), 'crm.whatsapp_access_token', TOKEN);
  });
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), fn);
  const asOwner = <R>(work: (ctx: Ctx) => Promise<R>) => runInTransaction(owner, WRITE, { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work);
  async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  const template = async (approval: string, params = 1) => (await sql<{ id: string; name: string }>(
    "insert into radcore.message_templates (name, language, params, approval) values ($1, 'en', $2, $3) returning id, name", [`t_${tag()}`, params, approval]))[0];
  const statusOf = async (id: string) => (await sql<{ status: string; error_code: string | null; provider_id: string | null }>(
    'select status, error_code, provider_id from radcore.outbound_messages where id = $1', [id]))[0];
  const refused = (p: Promise<unknown>) => p.then(() => 'queued', (e: { code?: string }) => e.code);

  /** The fake Cloud API: its next answer, and every call it saw. */
  const fake: { next: { status: number; body: string } | 'timeout'; calls: { url: string; auth: string | undefined; body: string }[] } = { next: { status: 200, body: '{}' }, calls: [] };
  const transport: Transport = {
    resolve: async () => [{ address: '157.240.1.1', family: 4 }],
    send: async (u, _to, init) => {
      fake.calls.push({ url: u.href, auth: init.headers['authorization'] ?? init.headers['Authorization'], body: String(init.body ?? '') });
      if (fake.next === 'timeout') throw new Error('timed out');
      return { status: fake.next.status, headers: {}, body: Buffer.from(fake.next.body) };
    },
  };
  const deps = () => ({ secrets: createSecrets(config().secrets),
    outbound: (credential: { scheme: string; token: string }) => createOutbound({ name: 'whatsapp', allowedOrigins: ['https://graph.facebook.com'], credential }, { log: console as never, transport }) });
  const open: OpenJob = (principal, jobId, work) => runInTransaction(db, WRITE, principal, `job-${jobId}`, work);
  const send = (id: string) => whatsappSendJob(deps()).handle({ input: { id }, by: 'system:whatsapp-send' }, randomUUID(), { open, load: async () => null, alert: async () => undefined });
  const hook = async (payload: object) => {
    const text = JSON.stringify(payload);
    const [row] = await sql<{ id: string }>("insert into radcore.webhook_deliveries (source, delivery_id, body_sha256, payload) values ('POST /hooks/whatsapp', $1, $2, $3) returning id",
      [randomUUID(), createHash('sha256').update(text + randomUUID()).digest('hex'), text]);
    const delivery: WebhookDelivery = { id: row?.id ?? '', source: 'POST /hooks/whatsapp', deliveryId: randomUUID(), payload: text };
    await as({ kind: 'system', name: 'whatsapp', permissions: ['leads:read', 'leads:write'] }, (ctx) => whatsappMessage(ctx, delivery));
  };
  const statuses = (id: string, ...list: { status: string; errors?: { code: number }[] }[]) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{
    field: 'messages', value: { messaging_product: 'whatsapp', statuses: list.map((s) => ({ id, recipient_id: '919700011122', timestamp: '1767436900', ...s })) } }] }] });

  it('sends a queued template through the fake, then goes delivered and read as WhatsApp says, never back', async () => {
    const t = await template('approved');
    const phone = mobile();
    const { id } = await as(STAFF, (ctx) => queueMessage(ctx, { template: t?.name ?? '', phone, params: ['Asha'] }));
    expect((await statusOf(id))?.status).toBe('queued');
    fake.next = { status: 200, body: JSON.stringify({ messages: [{ id: 'wamid.SENT1' }] }) };
    fake.calls = [];
    await send(id);
    expect(await statusOf(id)).toEqual({ status: 'sent', error_code: null, provider_id: 'wamid.SENT1' });
    // The token travels only in Authorization, the number only in the body; the call goes to the configured number's route.
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe(`https://graph.facebook.com/v21.0/${PHONE_ID}/messages`);
    expect(fake.calls[0]?.auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(fake.calls[0]?.body ?? '{}')).toMatchObject({ to: phone.slice(1), type: 'template', template: { name: t?.name, language: { code: 'en' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] }] } });
    // A job run again for the same message sends nothing.
    await send(id);
    expect(fake.calls).toHaveLength(1);
    await hook(statuses('wamid.SENT1', { status: 'delivered' }));
    expect((await statusOf(id))?.status).toBe('delivered');
    await hook(statuses('wamid.SENT1', { status: 'read' }));
    await hook(statuses('wamid.SENT1', { status: 'sent' }, { status: 'delivered' }));
    expect((await statusOf(id))?.status).toBe('read');
    // A status for a message we never sent is dropped.
    await hook(statuses('wamid.NOBODY', { status: 'read' }));
  });

  it('refuses an unapproved template, wrong parameters, an opted-out number, and a person past their daily limit', async () => {
    const t = await template('approved');
    const draft = await template('pending');
    const queue = (name: string | undefined, phone: string, p: Principal = STAFF, params = ['x']) => refused(as(p, (ctx) => queueMessage(ctx, { template: name ?? '', phone, params })));
    expect(await queue(draft?.name, mobile())).toBe('template_not_approved');
    expect(await queue(t?.name, mobile(), STAFF, [])).toBe('wrong_params');
    expect(await queue(`nope_${tag()}`, mobile())).toBe('unknown_template');
    const out = mobile();
    await as({ kind: 'system', name: 'whatsapp', permissions: [] }, (ctx) => recordOptOut(ctx, out, true, new Date('2026-01-01T00:00:00Z')));
    expect(await queue(t?.name, out)).toBe('opted_out');
    // A number in local form is normalised first: it meets the opt-out, and an unreadable one is refused, not a 500.
    expect(await queue(t?.name, out.slice(3))).toBe('opted_out');
    expect(await queue(t?.name, 'not a number')).toBe('invalid_input');
    const local = mobile();
    const { id: localId } = await as(STAFF, (ctx) => queueMessage(ctx, { template: t?.name ?? '', phone: local.slice(3), params: ['x'] }));
    expect((await sql<{ phone: string }>('select phone from radcore.outbound_messages where id = $1', [localId]))[0]?.phone).toBe(local);
    // The limit counts a person's own sends in the India day; one past it is refused.
    await sql("insert into radcore.settings (key, value) values ('platform.whatsapp_daily_limit', '2') on conflict (key) do update set value = excluded.value");
    const me: Principal = { kind: 'user', userId: randomUUID(), permissions: ['integrations:manage'] };
    expect([await queue(t?.name, mobile(), me), await queue(t?.name, mobile(), me), await queue(t?.name, mobile(), me)]).toEqual(['queued', 'queued', 'daily_limit']);
    await sql("delete from radcore.settings where key = 'platform.whatsapp_daily_limit'");
  });

  it('records a refusal as failed with WhatsApp’s code, and a timeout or a 5xx as unknown, never retried by itself', async () => {
    const t = await template('approved');
    const queue = async () => (await as(STAFF, (ctx) => queueMessage(ctx, { template: t?.name ?? '', phone: mobile(), params: ['x'] }))).id;
    const [failed, timedOut, boom] = [await queue(), await queue(), await queue()] as [string, string, string];
    fake.next = { status: 400, body: JSON.stringify({ error: { code: 132001, message: 'Template does not exist' } }) };
    await send(failed);
    expect(await statusOf(failed)).toMatchObject({ status: 'failed', error_code: '132001' });
    fake.next = 'timeout';
    await send(timedOut);
    expect(await statusOf(timedOut)).toMatchObject({ status: 'unknown', provider_id: null });
    fake.next = { status: 503, body: '' };
    await send(boom);
    expect((await statusOf(boom))?.status).toBe('unknown');
    // An unknown message is sent again by a person, or marked sent; a sent one is neither.
    fake.next = { status: 200, body: JSON.stringify({ messages: [{ id: `wamid.AGAIN${tag()}` }] }) };
    await as(STAFF, (ctx) => resendMessage(ctx, { id: timedOut }));
    expect((await statusOf(timedOut))?.status).toBe('queued');
    await send(timedOut);
    expect((await statusOf(timedOut))?.status).toBe('sent');
    await as(STAFF, (ctx) => markSent(ctx, { id: boom }));
    expect((await statusOf(boom))?.status).toBe('sent');
    expect(await refused(as(STAFF, (ctx) => markSent(ctx, { id: boom })))).toBe('not_unknown');
    expect(await refused(as(STAFF, (ctx) => resendMessage(ctx, { id: failed })))).toBe('not_unknown');
    // The list shows the last four digits only, never the whole number.
    const listed = (await as(STAFF, (ctx) => messagesOf(ctx, { status: 'failed' }))).messages.find((m) => m.id === failed);
    expect(listed?.phone).toMatch(/\d{4}$/);
    expect(listed?.phone).not.toMatch(/\+91/);
  });

  it('moves a message left sending to unknown, and takes template approvals from WhatsApp', async () => {
    const t = await template('approved');
    const { id } = await as(STAFF, (ctx) => queueMessage(ctx, { template: t?.name ?? '', phone: mobile(), params: ['x'] }));
    await sql("update radcore.outbound_messages set status = 'sending', sending_at = now() - interval '20 minutes' where id = $1", [id]);
    const alerts: string[] = [];
    await as({ kind: 'system', name: 'messages-stuck', permissions: [] }, (ctx) => watchStuckMessages(ctx, null, { jobId: 'x', alert: async (m) => { alerts.push(m); } }));
    expect((await statusOf(id))?.status).toBe('unknown');
    expect(alerts.join()).toContain('unknown');
    // The sync reads the account's templates and sets the approval of the ones we hold.
    const pending = await template('pending');
    await sql("insert into radcore.settings (key, value) values ('crm.whatsapp_business_account_id', to_jsonb('9988776655'::text)) on conflict (key) do update set value = excluded.value");
    fake.next = { status: 200, body: JSON.stringify({ data: [{ name: pending?.name, language: 'en', status: 'APPROVED' }, { name: 'not_ours', language: 'en', status: 'APPROVED' }] }) };
    await whatsappTemplatesSyncJob(deps()).handle({ input: {}, by: 'system:whatsapp-templates' }, randomUUID(), { open, load: async () => null, alert: async () => undefined });
    expect((await sql<{ approval: string }>('select approval from radcore.message_templates where id = $1', [pending?.id]))[0]?.approval).toBe('approved');
  });
});
