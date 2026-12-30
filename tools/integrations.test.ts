// RAD-196 (ADR-013 §4, §7, §11; RC-084) on a real PostgreSQL and pg-boss: a webhook job ends a delivery as done, held or
// refused (a payload that fails to parse is refused once and never retried); the status routes show each source's
// secret, latest delivery, and stuck, refused and held counts without a payload; a stuck delivery is sent again under
// integrations:retry, and a processed one is not; the daily watch alerts on a failed check or an ending token.
// Here in tools/ because it calls the API with fetch (ADR-002 L8).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { defineContract, requestFor, type Contract } from '@radcore/lib-common';
import {
  defineRoute, defineWebhook, defineWebhookJob, listDeliveries, listSources, loadConfig, retryDelivery, watchSecretExpiry, webhookDelivery, type Ctx, type Principal,
} from '@radcore/lib-platform';
import { listIntegrationDeliveries, listIntegrationSources, retryIntegrationDelivery } from '@radcore/lib-platform/contract';
import { createDatabase, relayOutbox, runInTransaction, runJobs } from '@radcore/lib-platform/runtime';
// The full pg-boss queue: relayOutbox sends to it; the apps' queue can't (RAD-44).
import { createJobQueue } from '../packages/lib-platform/src/db/client.ts';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp, listen } from '../apps/api/src/app.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ APP_ENV: 'ci', NODE_ENV: 'test', DATABASE_URL: url ?? '' }), 'api');
const logger = () => ({ info: vi.fn<(m: string) => void>(), error: vi.fn<(m: string, e?: unknown) => void>() });
const person = (...permissions: string[]): Principal => ({ kind: 'user', userId: randomUUID(), permissions });

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the integration tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('integration status and outcomes', { timeout: 60_000 }, () => {
  const tag = randomBytes(4).toString('hex');
  const secretName = `sales.test_${tag}`;
  const contract = defineContract({ method: 'POST', path: `/hooks/test-${tag}`, auth: 'webhook', perm: null,
    tx: { readOnly: false, isolation: 'read committed' }, input: z.unknown(), output: z.object({}) });
  const job = { name: `test.integration-${tag}`, principal: { kind: 'system', name: 'test-orders', permissions: [] },
    input: webhookDelivery, retries: 0 } as const;
  const hook = defineWebhook(contract, () => ({ valid: false }), job, { secret: secretName });
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const handled = vi.fn<(payload: string) => void>();
  const state: { queue?: ReturnType<typeof createJobQueue>; stops: { stop(): Promise<void> }[] } = { stops: [] };
  const BODY = z.object({ kind: z.enum(['ok', 'held']) });

  beforeAll(async () => {
    const queue = createJobQueue(config().database, logger());
    state.queue = queue;
    state.stops.push(await runJobs(queue, [defineWebhookJob(job, async (_ctx, delivery) => {
      handled(delivery.payload);
      // The payload's shape is checked as a provider's parser does: a JSON or zod failure is a refusal, not a retry.
      const body = BODY.parse(JSON.parse(delivery.payload));
      return body.kind === 'held' ? { outcome: 'held' as const, note: 'A test order waits for a person' } : undefined;
    })], logger(), { db }));
  });
  afterAll(async () => {
    for (const s of state.stops.reverse()) await s.stop();
    await pool.end();
    await su.end();
  });

  async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = [], backdated = false): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      // The stamp trigger sets created_at to now(); a delivery that has been waiting for an hour needs it switched off.
      if (backdated) await c.query('set local session_replication_role = replica');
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
  /** A delivery as the intake stores it, `ago` minutes old. */
  const store = async (payload: string, ago = 0): Promise<string> => (await sql<{ id: string }>(
    `insert into radcore.webhook_deliveries (source, delivery_id, body_sha256, payload, created_at)
     values ($1, $2, $3, $4, now() - make_interval(mins => $5)) returning id`,
    [hook.source, randomUUID(), createHash('sha256').update(randomUUID()).digest('hex'), payload, ago], ago > 0))[0]?.id ?? '';
  const row = async (id: string) => (await sql<{ outcome: string | null; note: string | null; processed: boolean }>(
    'select outcome, note, processed_at is not null as processed from radcore.webhook_deliveries where id = $1', [id]))[0];
  const relay = () => relayOutbox(db, state.queue ?? (() => { throw new Error('no queue'); })(), logger(), { only: [job.name] });
  const settled = (id: string) => vi.waitFor(async () => {
    await relay();
    expect((await row(id))?.processed).toBe(true);
  }, { timeout: 30_000, interval: 250 });
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, { readOnly: false, isolation: 'read committed' }, p, randomUUID(), fn);

  async function api<T>(who: Principal, fn: (send: (c: Contract, input: unknown) => Promise<[number, Record<string, unknown>]>) => Promise<T>): Promise<T> {
    const server = await listen(createApp(config(), logger(), { db, authenticate: async () => who, routes: [defineRoute(listIntegrationSources, listSources), defineRoute(listIntegrationDeliveries, listDeliveries),
      defineRoute(retryIntegrationDelivery, retryDelivery)], webhooks: [] }),
      0, '127.0.0.1');
    try {
      return await fn(async (c, input) => {
        const sent = requestFor(c, input);
        const res = await fetch(`http://127.0.0.1:${server.port}${sent.path}`, { method: sent.method, body: sent.body ?? null,
          headers: { 'content-type': 'application/json', origin: config().publicOrigin, 'sec-fetch-site': 'same-origin', 'idempotency-key': randomUUID() } });
        return [res.status, (await res.json()) as Record<string, unknown>];
      });
    } finally {
      await server.stop();
    }
  }
  const statusOf = (who: Principal) => api(who, async (send) => {
    const [status, body] = await send(listIntegrationSources, {});
    return [status, (body['sources'] as { source: string; [k: string]: unknown }[] | undefined)?.find((s) => s.source === hook.source)] as const;
  });

  it('ends a delivery done, held or refused (never retrying a refusal), and shows each source’s status and deliveries without payloads', async () => {
    const ok = await store(JSON.stringify({ kind: 'ok' }));
    const held = await store(JSON.stringify({ kind: 'held' }));
    const bad = await store('not json at all {');
    const shape = await store(JSON.stringify({ kind: 'surprise' }));
    for (const id of [ok, held, bad, shape]) {
      await as({ kind: 'system', name: 'test-relay', permissions: [] }, (ctx) => ctx.jobs.send(job, { id }));
      await settled(id);
    }
    expect(await row(ok)).toEqual({ outcome: 'done', note: null, processed: true });
    expect(await row(held)).toEqual({ outcome: 'held', note: 'A test order waits for a person', processed: true });
    expect(await row(bad)).toEqual({ outcome: 'refused', note: 'What the provider sent couldn’t be read.', processed: true });
    // The parser's own words about the shape, and never the body's text.
    expect((await row(shape))?.outcome).toBe('refused');
    expect((await row(shape))?.note).toMatch(/^What the provider sent couldn’t be read\. \(kind: /);
    expect((await row(shape))?.note).not.toContain('surprise');
    expect(handled.mock.calls.filter(([p]) => p === 'not json at all {')).toHaveLength(1);

    // Then the status the screen reads: counts from the four above and a stuck one, never a payload.
    await sql("insert into radcore.integration_secrets (name, ciphertext, key_id) values ($1, 'x', 'local:test') on conflict do nothing", [secretName]);
    await store(JSON.stringify({ kind: 'ok' }), 90);
    const [status, found] = await statusOf(person('integrations:read'));
    expect(status).toBe(200);
    expect(found).toMatchObject({ source: hook.source, secretSet: true, stuck: 1, refused: 2, held: 1 });
    expect(JSON.stringify(found)).not.toContain('"payload"');
    // A delivery a provider sent as a test is shown apart: it isn't the last real one (RAD-200).
    expect(found?.['lastTestAt']).toBeNull();
    const real = found?.['lastDeliveryAt'];
    const test = await store(JSON.stringify({ kind: 'ok' }));
    await sql("update radcore.webhook_deliveries set note = 'Test lead', outcome = 'done', processed_at = now() where id = $1", [test]);
    const [, after] = await statusOf(person('integrations:read'));
    expect([after?.['lastDeliveryAt'], typeof after?.['lastTestAt']]).toEqual([real, 'string']);
    expect((await statusOf(person('integrations:retry')))[0]).toBe(403);
    // And its deliveries, filtered, without payloads.
    await api(person('integrations:read'), async (send) => {
      const list = async (status?: string) => {
        const [code, body] = await send(listIntegrationDeliveries, { filter: { source: hook.source, ...(status === undefined ? {} : { status }) }, limit: 50 });
        expect(code).toBe(200);
        return body['items'] as { outcome: string | null; processedAt: string | null }[];
      };
      expect((await list('refused')).map((d) => d.outcome)).toEqual(['refused', 'refused']);
      expect((await list('held')).map((d) => d.outcome)).toEqual(['held']);
      expect((await list('stuck')).map((d) => d.processedAt)).toEqual([null]);
      expect((await list()).some((d) => 'payload' in d)).toBe(false);
    });
  });

  it('skips a delivery already processed when its job is sent again', async () => {
    const payload = JSON.stringify({ kind: 'ok', twice: randomUUID() });
    const id = await store(payload);
    const send = () => as({ kind: 'system', name: 'test-relay', permissions: [] }, (ctx) => ctx.jobs.send(job, { id }));
    await send();
    await settled(id);
    await send();
    // Both jobs for the delivery have run to the end: the second one found it processed and did nothing.
    await vi.waitFor(async () => {
      await relay();
      const { rows } = await su.query<{ n: string }>(
        "select count(*) as n from pgboss.job where name = $1 and state = 'completed' and data::text like $2", [job.name, `%${id}%`]);
      expect(Number(rows[0]?.n)).toBe(2);
    }, { timeout: 30_000, interval: 250 });
    expect(handled.mock.calls.filter(([p]) => p === payload)).toHaveLength(1);
  });

  it('sends a stuck delivery again under integrations:retry, and refuses a processed one, an unknown one and a person without the key', async () => {
    const stuck = await store(JSON.stringify({ kind: 'ok' }), 60);
    const done = await store(JSON.stringify({ kind: 'ok' }));
    await as({ kind: 'system', name: 'test-relay', permissions: [] }, (ctx) => ctx.jobs.send(job, { id: done }));
    await settled(done);
    await api(person('integrations:retry'), async (send) => {
      const retry = retryIntegrationDelivery;
      expect(await send(retry, { id: done })).toMatchObject([422, { code: 'not_retryable' }]);
      expect((await send(retry, { id: randomUUID() }))[0]).toBe(404);
      expect(await send(retry, { id: stuck })).toEqual([200, {}]);
    });
    await settled(stuck);
    expect((await row(stuck))?.outcome).toBe('done');
    await api(person('integrations:read'), async (send) => {
      expect((await send(retryIntegrationDelivery, { id: stuck }))[0]).toBe(403);
    });
  });

  it('alerts daily on a source whose last check failed or whose token ends within two weeks, and on nothing else', async () => {
    const [failed, soon, fine] = [`t-${tag}-failed`, `t-${tag}-soon`, `t-${tag}-fine`];
    await sql(`insert into radcore.integration_checks (source, checked_at, ok_at, error_code, expires_at) values
      ($1, now(), null, 'token_rejected', null), ($2, now(), now(), null, now() + interval '5 days'),
      ($3, now(), now(), null, now() + interval '60 days')`, [failed, soon, fine]);
    const alerts: string[] = [];
    await as({ kind: 'system', name: 'secrets-expiry', permissions: [] }, (ctx) => watchSecretExpiry(ctx, null,
      { jobId: 'test', alert: async (m) => { alerts.push(m); } }));
    const ours = alerts.filter((m) => m.includes(`t-${tag}`));
    expect(ours).toHaveLength(2);
    expect(ours.find((m) => m.includes(failed))).toContain('token_rejected');
    expect(ours.find((m) => m.includes(soon))).toContain('expires on');
  });
});
