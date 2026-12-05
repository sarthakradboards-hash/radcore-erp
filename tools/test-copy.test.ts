// RAD-175 (ADR-004 §7): the Vercel test copy. Its function starts only as APP_ENV review over a database carrying the
// sample-data marker, and over that database anything that queues a job is refused, plainly, since no worker runs
// there. In a database of its own: the marker refuses every job, which every other file's tests send.
import { randomUUID } from 'node:crypto';
import { AppError } from '@radcore/lib-platform';
import { createDatabase, FUNCTION_IDLE_MS, runInTransaction, SAMPLE_DATA_MARKER, startFunction, startOnDemand } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const SILENT = { LOG_LEVEL: 'silent' };
const started = (env: Record<string, string | undefined>) => startFunction('api', env, async ({ pool }) => {
  await pool.end();
  return 'started';
}).then((v) => v, (e: unknown) => String(e));

it('refuses any APP_ENV but review, and a refused setting, before touching the database', async () => {
  expect(await started(testSettings(SILENT))).toMatch(/runs only on the test copy \(APP_ENV review\), not development/);
  expect(await started(testSettings({ ...SILENT, APP_ENV: 'review' }))).toMatch(/NODE_ENV must be production/);
});

it('shares one start between waiting requests, and tries a failed start again on the next', async () => {
  let runs = 0;
  const ready = startOnDemand(async () => {
    runs += 1;
    if (runs === 1) throw new Error('Connection terminated due to connection timeout');
    return `start ${runs}`;
  });
  const first = await Promise.all([ready(), ready()].map((p) => p.then((v) => v, (e: unknown) => String(e))));
  expect(first).toEqual(['Error: Connection terminated due to connection timeout', 'Error: Connection terminated due to connection timeout']);
  expect([await ready(), await ready(), runs]).toEqual(['start 2', 'start 2', 2]);
});

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the test-copy tests must run, not skip');
});

describe.skipIf(!adminUrl)('over the database', { timeout: 60_000 }, () => {
  const own: { db?: Awaited<ReturnType<typeof freshDatabase>>; su?: pg.Pool; app?: pg.Pool } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  beforeAll(async () => {
    own.db = await freshDatabase(adminUrl ?? '');
    own.su = new pg.Pool({ connectionString: own.db.superUrl, max: 1 });
    own.app = new pg.Pool({ connectionString: own.db.appUrl, max: 1 });
  }, 120_000);
  afterAll(async () => {
    await own.app?.end();
    await own.su?.end();
    await own.db?.drop();
  }, 120_000);
  const review = () => {
    // The test database trusts the login, so the password is only there to pass the settings check.
    const withPassword = new URL(made(own.db).appUrl);
    withPassword.password = testPassword();
    return testSettings({ ...SILENT, NODE_ENV: 'production', APP_ENV: 'review', PUBLIC_ORIGIN: 'https://review.example.test',
      DATABASE_URL: withPassword.toString(), DB_POOL_MAX: '1' });
  };
  const job = { name: 'test-copy-probe', input: z.object({}) };
  const queue = () => runInTransaction(createDatabase(made(own.app)), { readOnly: false, isolation: 'read committed' },
    { kind: 'system', name: 'test', permissions: [] }, randomUUID(), (ctx) => ctx.jobs.send(job, {}))
    .then(() => 'queued', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

  it('refuses a database without the sample-data marker, and starts once it has one; then no job is queued', async () => {
    expect([await started(review()), await queue()]).toEqual([expect.stringMatching(/no sample-data marker/), 'queued']);
    await made(own.su).query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.settings (key, value) select $1, '{"month": "2026-10"}' from p`, [SAMPLE_DATA_MARKER.key]);
    expect([await started(review()), await queue()]).toEqual(['started', 'needs_worker']);
  });
  // The pooler's session mode has few slots: a function's pool is as small as DB_POOL_MAX says and gives an idle connection back.
  it('starts with a pool that gives an idle connection back, at the size DB_POOL_MAX says', async () => {
    const seen = await startFunction('api', review(), async ({ pool }) => {
      const s = [pool.options.max, pool.options.idleTimeoutMillis, pool.options.allowExitOnIdle];
      await pool.end();
      return s;
    });
    expect(seen).toEqual([1, FUNCTION_IDLE_MS, true]);
  });
});
