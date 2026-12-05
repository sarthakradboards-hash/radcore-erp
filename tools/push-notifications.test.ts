// RAD-182 (the phone push) on a real PostgreSQL as the runtime login: a person's own devices under /me (only the push
// services we send to; a device changing hands moves), the public key served from the stored private key, and the push
// job, which sends the Service No encrypted to each device after the commit, deletes a device the push service says is
// gone (404, 410), fails on any other refusal so it is retried, and sends nothing where no key is stored.
import { createECDH, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import {
  addPushSubscription, AppError, createSecrets, defineNotification, deletePushSubscription, loadConfig, notify, pushKey, pushKeyBefore, storeSecret, type Ctx,
  type Outbound, type Principal,
} from '@radcore/lib-platform';
import { createDatabase, pushNotificationJob, runInTransaction } from '@radcore/lib-platform/runtime';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { PUSH_SECRET, vapidPublicKey } from '../packages/lib-platform/src/push.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const FCM = 'https://fcm.googleapis.com/fcm/send/';
const b64 = (b: Buffer) => b.toString('base64url');

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the push tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('phone push', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const owner = createDatabase(su);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const config = () => loadConfig(testSettings(), 'api');
  const secrets = () => createSecrets(config().secrets);
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), fn);
  const asOwner = <R>(work: (ctx: Ctx) => Promise<R>) =>
    runInTransaction(owner, WRITE, { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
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
  const user = async () => (await sql<{ id: string }>(`insert into radcore.users (email, display_name, status, password_hash, role)
    values ($1, 'Test', 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', 'technician') returning id`, [`p.${randomBytes(4).toString('hex')}@example.in`]))[0]?.id ?? '';
  const person = (userId: string): Principal => ({ kind: 'user', userId, permissions: ['session:read'], ownScope: [] });
  /** A device as a browser would subscribe: its keys are ours, so a body sent to it can be read back. */
  const device = () => {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    return { ecdh, endpoint: `${FCM}${randomBytes(12).toString('hex')}`, p256dh: b64(ecdh.getPublicKey()), auth: b64(randomBytes(16)) };
  };
  const read = (body: Buffer, d: ReturnType<typeof device>): string => {
    const senderPublic = body.subarray(21, 86);
    const text = (t: string) => Buffer.concat([Buffer.from(t), Buffer.from([0])]);
    const ikm = Buffer.from(hkdfSync('sha256', d.ecdh.computeSecret(senderPublic), Buffer.from(d.auth, 'base64url'),
      Buffer.concat([text('WebPush: info'), d.ecdh.getPublicKey(), senderPublic]), 32));
    const gcm = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, body.subarray(0, 16), text('Content-Encoding: aes128gcm'), 16)),
      Buffer.from(hkdfSync('sha256', ikm, body.subarray(0, 16), text('Content-Encoding: nonce'), 12)));
    gcm.setAuthTag(body.subarray(-16));
    return Buffer.concat([gcm.update(body.subarray(86, -16)), gcm.final()]).subarray(0, -1).toString();
  };

  it('saves a device for its owner, refuses a push service we do not send to, and moves it when it changes hands', async () => {
    const [a, b] = [await user(), await user()];
    const d = device();
    await as(person(a), (ctx) => addPushSubscription(ctx, d));
    expect(await code(as(person(a), (ctx) => addPushSubscription(ctx, { ...d, endpoint: 'https://push.example.net/x' })))).toBe('unsupported_push_service');
    await as(person(b), (ctx) => addPushSubscription(ctx, d));
    expect((await sql<{ user_id: string }>('select user_id from radcore.push_subscriptions where endpoint = $1', [d.endpoint]))).toEqual([{ user_id: b }]);
    // Only their own: a removes b's device, and nothing happens.
    await as(person(a), (ctx) => deletePushSubscription(ctx, { endpoint: d.endpoint }));
    expect(await sql('select 1 from radcore.push_subscriptions where endpoint = $1', [d.endpoint])).toHaveLength(1);
    await as(person(b), (ctx) => deletePushSubscription(ctx, { endpoint: d.endpoint }));
    expect(await sql('select 1 from radcore.push_subscriptions where endpoint = $1', [d.endpoint])).toHaveLength(0);
  });

  it('refuses a key that is not a point on the curve', async () => {
    const a = await user();
    const d = { ...device(), p256dh: b64(Buffer.alloc(65, 7)) };
    expect(await code(as(person(a), (ctx) => addPushSubscription(ctx, d)))).toBe('invalid_push_key');
  });

  it('keeps no address or key in its audit trail', async () => {
    const a = await user();
    const d = device();
    await as(person(a), (ctx) => addPushSubscription(ctx, d));
    const trail = await sql<{ n: string }>(`select count(*) as n from radcore.audit_log where table_name = 'push_subscriptions'
      and (changed::text like $1 or changed::text like $2)`, [`%${d.p256dh}%`, `%${d.endpoint}%`]);
    expect(trail[0]?.n).toBe('0');
  });

  it('serves the public key of the stored private key, or none where there is no key', async () => {
    const privateKey = b64(randomBytes(32));
    await storeSecret(asOwner, secrets(), PUSH_SECRET, privateKey);
    const deps = { read: <R>(w: (c: Ctx) => Promise<R>) => as(person(randomUUID()), w), secrets: secrets(), principal: person(randomUUID()), cookie: undefined };
    const key = await pushKeyBefore({}, deps);
    expect(key).toBe(vapidPublicKey(privateKey));
    expect(await pushKey({} as Ctx, {}, { before: key })).toEqual({ publicKey: key });
  });

  describe('the push job', () => {
    const calls: { url: string; credential: { scheme: string; token: string }; headers: Record<string, string>; body: Buffer }[] = [];
    const answers = new Map<string, number>();
    const job = () => pushNotificationJob({ secrets: secrets(), publicOrigin: 'https://erp.example.test',
      outbound: (credential): Outbound => ({ request: async (u, init) => {
        calls.push({ url: String(u), credential, headers: init?.headers ?? {}, body: init?.body as Buffer });
        return { status: answers.get(String(u)) ?? 201, headers: {}, body: Buffer.alloc(0), url: String(u) };
      } }) });
    const run = (userId: string, text = 'S1043') => job().handle({ input: { userId, text }, by: 'system:push' }, randomUUID(),
      { open: (p, id, work) => runInTransaction(db, WRITE, p, `job-${id}`, work), load: async () => null, alert: async () => undefined });
    const subscribe = async (userId: string) => {
      const d = device();
      await as(person(userId), (ctx) => addPushSubscription(ctx, d));
      return d;
    };

    it('sends each device the Service No alone, encrypted for it, with a VAPID credential, and deletes a device the service says is gone', async () => {
      await storeSecret(asOwner, secrets(), PUSH_SECRET, b64(randomBytes(32)));
      const a = await user();
      const [phone, old, other] = [await subscribe(a), await subscribe(a), await subscribe(await user())];
      answers.set(old.endpoint, 410);
      calls.length = 0;
      await run(a);
      expect(calls.map((c) => c.url).toSorted()).toEqual([phone.endpoint, old.endpoint].toSorted());
      expect(calls.some((c) => c.url === other.endpoint)).toBe(false);
      const sent = calls.find((c) => c.url === phone.endpoint);
      expect(JSON.parse(read(sent?.body ?? Buffer.alloc(0), phone))).toEqual({ title: 'New job', body: 'S1043' });
      expect(sent?.credential.scheme).toBe('vapid');
      expect(sent?.credential.token).toMatch(/^t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
      expect(sent?.headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'high' });
      expect(await sql('select 1 from radcore.push_subscriptions where endpoint = $1', [old.endpoint])).toHaveLength(0);
      expect(await sql('select 1 from radcore.push_subscriptions where endpoint = $1', [phone.endpoint])).toHaveLength(1);
    });

    it('fails on a refusal that is not "gone", so the job is retried, and keeps the device', async () => {
      await storeSecret(asOwner, secrets(), PUSH_SECRET, b64(randomBytes(32)));
      const a = await user();
      const d = await subscribe(a);
      answers.set(d.endpoint, 503);
      await expect(run(a)).rejects.toThrow(/not reached/);
      expect(await sql('select 1 from radcore.push_subscriptions where endpoint = $1', [d.endpoint])).toHaveLength(1);
    });

    it('deletes a device whose stored key cannot be used, still sends the others, and deletes on a 404 too', async () => {
      await storeSecret(asOwner, secrets(), PUSH_SECRET, b64(randomBytes(32)));
      const a = await user();
      const [good, gone404] = [await subscribe(a), await subscribe(a)];
      // A key of the right shape that is no point on the curve gets past the table's CHECK, so the job meets it.
      const bad = { endpoint: `${FCM}${randomBytes(12).toString('hex')}`, p256dh: b64(Buffer.alloc(65, 7)), auth: b64(randomBytes(16)) };
      await sql('insert into radcore.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)', [a, bad.endpoint, bad.p256dh, bad.auth]);
      answers.set(gone404.endpoint, 404);
      calls.length = 0;
      await run(a);
      expect(calls.some((c) => c.url === good.endpoint)).toBe(true);
      for (const d of [bad, gone404]) expect(await sql('select 1 from radcore.push_subscriptions where endpoint = $1', [d.endpoint])).toHaveLength(0);
      expect(await sql('select 1 from radcore.push_subscriptions where endpoint = $1', [good.endpoint])).toHaveLength(1);
    });

    it('sends nothing for a person with no device', async () => {
      calls.length = 0;
      await run(await user());
      expect(calls).toEqual([]);
    });
  });

  it('queues the push job from notify, in the save, only when given a push text', async () => {
    const a = await user();
    const kind = defineNotification('platform.push_test', { table: 'users', label: 'Test' });
    const queued = async (text: string) => sql("select 1 from radcore.jobs_outbox where name = $1 and data->>'userId' = $2 and data->>'text' = $3",
      ['platform.push-notification', a, text]);
    await as(person(a), (ctx) => notify(ctx, kind, { to: a, recordId: a }));
    expect(await queued('S9001')).toHaveLength(0);
    await as(person(a), (ctx) => notify(ctx, kind, { to: a, recordId: a, push: 'S9001' }));
    expect(await queued('S9001')).toHaveLength(1);
    // A person who is not active gets nothing: no notification, no push.
    const off = await user();
    await sql("update radcore.users set status = 'disabled' where id = $1", [off]);
    await as(person(a), (ctx) => notify(ctx, kind, { to: off, recordId: off, push: 'S9003' }));
    expect(await sql('select 1 from radcore.notifications where user_id = $1', [off])).toHaveLength(0);
    expect(await queued('S9003')).toHaveLength(0);
    // A rolled-back save queues nothing.
    await as(person(a), async (ctx) => {
      await notify(ctx, kind, { to: a, recordId: a, push: 'S9002' });
      throw new Error('roll back');
    }).catch(() => undefined);
    expect(await queued('S9002')).toHaveLength(0);
  });
});
