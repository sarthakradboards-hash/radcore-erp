// RAD-200 (ADR-013 §6, §7; RC-213) on a real PostgreSQL and pg-boss, against the fake Graph server: a waiting Meta lead is
// fetched and made an enquiry once; the catch-up adds a form's missed lead once and skips those already in; the check
// records whether the token works and when it ends. The page token travels only in Authorization, never in a URL.
// Here in tools/ because it runs the worker's jobs against the database.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { fakeGraph, GRAPH_ORIGIN } from '@radcore/lib-integrations';
import { metaCatchUpJob, metaCheckJob, metaFetchJob, metaLead, catchUpMeta, checkMeta } from '@radcore/lib-crm';
import { createOutbound, createSecrets, loadConfig, storeSecret, type Ctx, type Principal, type Transport } from '@radcore/lib-platform';
import { createDatabase, relayOutbox, runInTransaction, runJobs } from '@radcore/lib-platform/runtime';
// The full pg-boss queue: relayOutbox sends to it; the apps' queue can't (RAD-44).
import { createJobQueue } from '../packages/lib-platform/src/db/client.ts';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ APP_ENV: 'ci', NODE_ENV: 'test', DATABASE_URL: url ?? '' }), 'api');
const logger = () => ({ info: vi.fn<(m: string) => void>(), error: vi.fn<(m: string, e?: unknown) => void>() });
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const JOBS = ['crm.meta-fetch', 'crm.meta-catch-up', 'crm.meta-check'];

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the integration tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('Meta leads, catch-up and check', { timeout: 90_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const owner = createDatabase(su);
  const secrets = createSecrets(config().secrets);
  const sent: { method: string; url: string; authorization: string | undefined; body: string }[] = [];
  const state: { queue?: ReturnType<typeof createJobQueue>; stops: { stop(): Promise<void> }[] } = { stops: [] };
  const asSystem = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, { kind: 'system', name: 'meta-leads', permissions: ['leads:read', 'leads:write'] }, randomUUID(), fn);
  const asPerson = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE,
    { kind: 'user', userId: randomUUID(), permissions: ['integrations:manage'] } satisfies Principal, randomUUID(), fn);
  const setToken = (token: string) => storeSecret((work) => runInTransaction(owner, WRITE, { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work),
    secrets, 'crm.meta_page_token', token);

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
  // The fake Graph, with what it was sent kept for the token checks below.
  const graph = fakeGraph();
  const transport: Transport = { resolve: graph.resolve, send: async (u, to, init) => {
    sent.push({ method: init.method, url: u.href, authorization: init.headers['authorization'], body: String(init.body ?? '') });
    return graph.send(u, to, init);
  } };
  const relay = () => relayOutbox(db, state.queue ?? (() => { throw new Error('no queue'); })(), logger(), { only: JOBS });
  const until = (check: () => Promise<boolean>) => vi.waitFor(async () => {
    await relay();
    expect(await check()).toBe(true);
  }, { timeout: 40_000, interval: 250 });
  const leadsOf = (ids: string[]) => sql<{ phone: string }>('select phone from radcore.leads where phone = any($1) order by phone', [ids.map((id) => `+9198${id.slice(-8)}`)]);
  /** A number of n digits, new each run, for the ids the fake Graph makes phones from. */
  const digits = (n: number) => String(randomInt(10 ** (n - 1), 10 ** n));
  const notice = (id: string, form: string) => ({ leadgenId: id, formId: form, pageId: '1' });
  const wait = async (id: string, form: string) => {
    // A delivery to hang the wait on, as the intake stores one.
    const [d] = await sql<{ id: string }>(`insert into radcore.webhook_deliveries (source, delivery_id, body_sha256, payload) values
      ('POST /hooks/meta-leads', $1, $2, '{}') returning id`, [randomUUID(), randomBytes(32).toString('hex')]);
    await asSystem((ctx) => metaLead(ctx, { id: d?.id ?? '', source: 'POST /hooks/meta-leads', deliveryId: 'x', payload: JSON.stringify({ object: 'page', entry: [{ changes: [{
      field: 'leadgen', value: { leadgen_id: notice(id, form).leadgenId, form_id: form, page_id: '1' } }] }] }) }));
  };

  beforeAll(async () => {
    const queue = createJobQueue(config().database, logger());
    state.queue = queue;
    const deps = { secrets, outbound: (credential: { scheme: string; token: string }) => createOutbound({ name: 'meta', allowedOrigins: [GRAPH_ORIGIN], credential },
      { log: logger(), transport }) };
    state.stops.push(await runJobs(queue, [metaFetchJob(deps), metaCatchUpJob(deps), metaCheckJob(deps)], logger(), { db }));
  });
  afterAll(async () => {
    for (const s of state.stops.reverse()) await s.stop();
    await pool.end();
    await su.end();
  });

  it('fetches a waiting lead and makes it an enquiry once, the token only in Authorization', async () => {
    const token = `fetch-${randomBytes(4).toString('hex')}-90d`;
    await setToken(token);
    const id = digits(10);
    await wait(id, '70001');
    await wait(id, '70001'); // Meta repeats a notice: one wait, one fetch
    await until(async () => (await leadsOf([id])).length === 1);
    expect(await sql('select fetched_at is not null as fetched from radcore.meta_lead_waits where leadgen_id = $1', [id])).toEqual([{ fetched: true }]);
    const calls = sent.filter((s) => s.url.endsWith(`/${id}`));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.authorization).toBe(`Bearer ${token}`);
    expect(sent.some((s) => s.url.includes(token))).toBe(false);
  });

  it('catches up a form’s missed lead once, and skips the one already in', async () => {
    await setToken(`catchup-${randomBytes(4).toString('hex')}-90d`);
    const form = digits(8);
    const [kept, missed] = [`${form}1`, `${form}2`];
    await wait(kept, form);
    await until(async () => (await leadsOf([kept])).length === 1);
    await asPerson((ctx) => catchUpMeta(ctx, { formId: form }));
    await until(async () => (await leadsOf([missed])).length === 1);
    await asPerson((ctx) => catchUpMeta(ctx, { formId: form }));
    // The second run has nothing to add: wait for both runs to finish, then count.
    await vi.waitFor(async () => {
      await relay();
      const [row] = await sql<{ n: string }>("select count(*) as n from pgboss.job where name = 'crm.meta-catch-up' and state = 'completed' and data::text like $1", [`%${form}%`]);
      expect(Number(row?.n)).toBe(2);
    }, { timeout: 40_000, interval: 250 });
    expect((await leadsOf([kept, missed])).length).toBe(2);
    expect(await sql('select count(*) as n from radcore.meta_lead_waits where form_id = $1', [form])).toEqual([{ n: '2' }]);
  });

  it('recovers a lead whose fetch was lost: a repeated notice fetches it, and so does a catch-up', async () => {
    await setToken(`recover-${randomBytes(4).toString('hex')}-90d`);
    const form = digits(8);
    const [byNotice, byCatchUp] = [`${form}1`, `${form}2`];
    // Two waits left unfetched, as when the fetch job dead-lettered.
    await sql(`insert into radcore.meta_lead_waits (leadgen_id, form_id, page_id, received_at) select unnest($1::text[]), $2, '1', now()`, [[byNotice, byCatchUp], form]);
    await wait(byNotice, form);
    await until(async () => (await leadsOf([byNotice])).length === 1);
    await asPerson((ctx) => catchUpMeta(ctx, { formId: form }));
    await until(async () => (await leadsOf([byCatchUp])).length === 1);
    expect(await sql('select count(*) as n from radcore.meta_lead_waits where form_id = $1 and fetched_at is null', [form])).toEqual([{ n: '0' }]);
  });

  it('follows the catch-up’s pages', async () => {
    await setToken(`pages-${randomBytes(4).toString('hex')}-90d`);
    const form = `${digits(7)}9`;
    await asPerson((ctx) => catchUpMeta(ctx, { formId: form }));
    await until(async () => (await leadsOf([`${form}1`, `${form}2`])).length === 2);
  });

  it('records the token’s check: working with its end, then refused, then no token', async () => {
    const check = async (until_: (r: Record<string, unknown>) => boolean) => {
      await asPerson((ctx) => checkMeta(ctx));
      let last: Record<string, unknown> = {};
      await until(async () => {
        [last = {}] = await sql(`select error_code, extract(epoch from expires_at - now()) / 86400 as days, checked_at > now() - interval '30 seconds' as fresh
          from radcore.integration_checks where source = $1`, ['POST /hooks/meta-leads']);
        return until_(last) && last['fresh'] === true;
      });
      return last;
    };
    await setToken(`check-${randomBytes(4).toString('hex')}-5d`);
    const soon = await check((r) => r['error_code'] === null && r['days'] !== null);
    const days = Number(soon['days']);
    expect(days).toBeGreaterThan(4.9);
    expect(days).toBeLessThan(5.1);
    expect(sent.filter((s) => s.url.endsWith('/debug_token')).every((s) => !s.url.includes('input_token') && s.method === 'POST')).toBe(true);
    await setToken(`check-${randomBytes(4).toString('hex')}-bad`);
    expect((await check((r) => r['error_code'] !== null))['error_code']).toBe('token_rejected');
    await sql("delete from radcore.integration_secrets where name = 'crm.meta_page_token'");
    expect((await check((r) => r['error_code'] === 'token_missing'))['error_code']).toBe('token_missing');
  });
});
