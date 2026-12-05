// RAD-162 (M5-16; ADR-009 §14, ADR-001 §8b) on PostgreSQL 16: the import engine with a made-up step, on made-up files
// (the repo is public: no real export is ever a fixture). A dry run lists every problem by row and column and writes
// nothing; a commit is refused until a clean dry run of the same file, runs every check again, and writes all or
// nothing; a step waits for the one before it; the header is found below title lines; and a run is its starter's. In a
// database of its own (RAD-79's freshDatabase), dropped when it ends, so its made-up tables (numeric with no CHECK)
// and committed steps never show to schema.test or another file.
import { randomUUID } from 'node:crypto';
import { amountCell, defineImport, defineImportJob, importOf, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { importContract } from '@radcore/lib-platform/contract';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { rawOf } from '../packages/db/src/tx.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const PERM = 'session:read';
const ROWS = 't_import_rows';
const HITS = 't_import_hits';
const APP = `import-engine-${randomUUID().slice(0, 8)}`;
const WRITE = { readOnly: false, isolation: 'read committed' } as const;

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the import engine tests must run, not skip');
});

describe.skipIf(!adminUrl)('the import engine', { timeout: 60_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll).
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  const db = () => made(own.db);
  // Each run of this file has its own steps, so another run's committed step never opens this one's.
  const tag = randomUUID().slice(0, 8);
  const first = importContract(`platform.first-${tag}`, PERM);
  const second = importContract(`platform.second-${tag}`, PERM);
  const Row = z.object({ Name: z.string().trim().min(1, 'Name it'), Amount: amountCell() });
  const names = (rows: readonly { value: { Name: string } }[]) => rows.map((r) => r.value.Name);
  const step = importOf(first, Row, {
    // A name twice in the file, or already stored, is that row's problem.
    check: async (ctx, rows) => {
      const stored = new Set(rows.length === 0 ? [] : (await rawOf(ctx.tx).execute(sql`select name from radcore.t_import_rows where name in ${names(rows)}`) as
        unknown as { rows: { name: string }[] }).rows.map((r) => r.name));
      const seen = new Set<string>();
      return rows.flatMap((r) => {
        const twice = seen.has(r.value.Name);
        seen.add(r.value.Name);
        return twice || stored.has(r.value.Name) ? [{ row: r.row, column: 'Name', message: `${r.value.Name} is there already` }] : [];
      });
    },
    write: async (ctx, rows) => {
      for (const r of rows) await rawOf(ctx.tx).execute(sql`insert into radcore.t_import_rows (name, amount) values (${r.value.Name}, ${r.value.Amount})`);
    },
  });
  const later = importOf(second, Row, { after: first.step, check: async () => [], write: async () => undefined });
  const [startFirst, getFirst] = defineImport(step);
  const [startSecond] = defineImport(later);
  const job = defineImportJob([step, later]);

  // The made-up files, by store key; each test uploads its own.
  const stored = new Map<string, string>();
  const files: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined, verifyUpload: async () => ({ size: 0, contentType: '' }),
    presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const upload = async (text: string) => {
    const id = randomUUID();
    const key = `import/${id}`;
    stored.set(key, text);
    await su().query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.files (id, kind, store_key, filename,
      content_type, size, status) select $1, 'import', $2, 'rows.csv', 'text/csv', $3, 'ready' from p`, [id, key, Math.max(1, text.length)]);
    return { id, key };
  };
  const person = async (): Promise<Principal & { kind: 'user' }> => {
    const { rows } = await su().query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Importer', 'accounts' from p returning id`, [`importer.${randomUUID()}@example.com`]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions: [PERM] };
  };
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db(), WRITE, p, randomUUID(), fn);
  // Starts a run as the API would, then runs its job as the worker would: the file read outside, then one transaction.
  const queued: { runId: string; step: string; key: string }[] = [];
  const start = (p: Principal, route: typeof startFirst, fileId: string, commit: boolean) =>
    as(p, async (ctx) => (await route?.service({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => {
      queued.push(input as { runId: string; step: string; key: string }); } } }, { fileId, commit }, { before: undefined })) as { id: string });
  const work = async (p: Principal, runId: string) => {
    const input = queued.find((q) => q.runId === runId);
    await job.handle({ input, by: `user:${p.kind === 'user' ? p.userId : ''}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(db(), tx ?? WRITE, principal, jobId, w, files),
      load: async () => p, alert: async () => undefined, files,
    });
    return as(p, async (ctx) => getFirst?.service(ctx, { id: runId }, { before: undefined }) as Promise<{ status: string; rows: number | null;
      problems: { row: number; column: string; message: string }[]; commit: boolean }>);
  };
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));
  const storedNames = async (of: readonly string[]) => (await su().query<{ name: string }>(`select name from radcore.${ROWS} where name = any($1)
    order by name`, [of])).rows.map((r) => r.name);

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 4, application_name: APP });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    await su().query(`create table radcore.${ROWS} (name text primary key, amount numeric(18, 2) not null)`);
    await su().query(`grant select, insert on radcore.${ROWS} to radcore_app`);
    // No unique key here, so a file written twice shows as twice its rows.
    await su().query(`create table radcore.${HITS} (name text not null)`);
    await su().query(`grant select, insert on radcore.${HITS} to radcore_app`);
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('lists every problem by row and column on a dry run and writes nothing, then commits a clean file whole', async () => {
    const me = await person();
    // A title line above the header, as an export has; a name twice, an amount that isn't one, and a blank name.
    const [a, b] = [`Alpha ${tag}`, `Beta ${tag}`];
    const bad = await upload(`Made-up export\nname,amount\n${a},"1,250.50"\n${a},10\n${b},ten\n,5\n`);
    const dry = await work(me, (await start(me, startFirst, bad.id, false)).id);
    expect([dry.status, dry.commit, dry.problems.map((x) => [x.row, x.column])]).toEqual(['refused', false, [[5, 'Amount'], [6, 'Name']]]);
    expect(await storedNames([a, b])).toEqual([]);
    // Fixed but for the repeat: the step's own check finds it.
    const twice = await upload(`Made-up export\nname,amount\n${a},"1,250.50"\n${a},10\n`);
    expect((await work(me, (await start(me, startFirst, twice.id, false)).id)).problems).toEqual([{ row: 4, column: 'Name', message: `${a} is there already` }]);
    // A commit before a clean dry run of the file is refused; after one it writes every row.
    const good = await upload(`name,amount\n${a},"1,250.50"\n${b},10\n`);
    expect(await code(start(me, startFirst, good.id, true))).toBe('import_not_dry_run');
    expect(await work(me, (await start(me, startFirst, good.id, false)).id)).toMatchObject({ status: 'checked', rows: 2, problems: [] });
    expect(await storedNames([a, b])).toEqual([]);
    expect(await work(me, (await start(me, startFirst, good.id, true)).id)).toMatchObject({ status: 'committed', rows: 2, commit: true });
    expect(await storedNames([a, b])).toEqual([a, b]);
    // The next step waits for this one, and now it may start.
    expect(await code(start(me, startSecond, good.id, false))).toBe('ok');
    // The same file again, or the same bytes uploaded again, would bring the rows in twice (auditor-2 on #498).
    expect(await code(start(me, startFirst, good.id, true))).toBe('import_committed');
    const again = await upload(`name,amount
${a},"1,250.50"
${b},10
`);
    expect(await code(start(me, startFirst, again.id, true))).toBe('import_not_dry_run');
    const recheck = await work(me, (await start(me, startFirst, again.id, false)).id);
    expect(recheck.problems.map((x) => x.message)).toEqual([`${a} is there already`, `${b} is there already`]);
  });

  it('refuses a step before the one it follows is committed, and a commit whose file changed since its dry run', async () => {
    const me = await person();
    const own = importContract(`platform.lone-${randomUUID().slice(0, 8)}`, PERM);
    const next = importOf(importContract(`platform.next-${randomUUID().slice(0, 8)}`, PERM), Row,
      { after: own.step, check: async () => [], write: async () => undefined });
    const [startNext] = defineImport(next);
    const f = await upload(`name,amount\nGamma ${tag},1\n`);
    expect(await code(start(me, startNext, f.id, false))).toBe('import_step_order');
    // A file whose bytes changed after its clean dry run (the same upload, written over): the commit refuses it whole.
    const c = await upload(`name,amount\nDelta ${tag},1\n`);
    expect((await work(me, (await start(me, startFirst, c.id, false)).id)).status).toBe('checked');
    stored.set(c.key, `name,amount\nDelta ${tag},1\nEpsilon ${tag},2\n`);
    const changed = await work(me, (await start(me, startFirst, c.id, true)).id);
    expect([changed.status, changed.problems.map((x) => x.message)]).toEqual(['refused', ['Do a dry run of this file first, and fix every problem it lists']]);
    expect(await storedNames([`Delta ${tag}`, `Epsilon ${tag}`])).toEqual([]);
  });

  it('shows a run to its starter only, and reads an unreadable file as the run’s one problem', async () => {
    const [me, other] = [await person(), await person()];
    const f = await upload('');
    const run = await work(me, (await start(me, startFirst, f.id, false)).id);
    expect([run.status, run.problems.map((x) => x.row)]).toEqual(['refused', [0]]);
    const id = queued.at(-1)?.runId ?? '';
    expect(await code(as(other, (ctx) => getFirst?.service(ctx, { id }, { before: undefined }) ?? Promise.reject()))).toBe('not_found');
  });

  it('commits a once-only step one time, and takes two commits of a file at once one after the other (auditor-2 on #498)', async () => {
    const me = await person();
    // The first commit to write holds its transaction open until the test lets it go, so the second is surely waiting.
    const writing = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const first = { pending: true };
    const once = importOf(importContract(`platform.once-${randomUUID().slice(0, 8)}`, PERM), Row, { once: true,
      check: async () => [],
      write: async (ctx, rows) => {
        for (const r of rows) await rawOf(ctx.tx).execute(sql`insert into radcore.t_import_hits (name) values (${r.value.Name})`);
        if (first.pending) {
          first.pending = false;
          writing.resolve();
          await gate.promise;
        }
      } });
    const [startOnce] = defineImport(once);
    const job = defineImportJob([once]);
    const workOnce = async (runId: string) => {
      const input = queued.find((q) => q.runId === runId);
      await job.handle({ input, by: `user:${me.userId}` }, randomUUID(), {
        open: (principal, jobId, w, tx) => runInTransaction(db(), tx ?? WRITE, principal, jobId, w, files),
        load: async () => me, alert: async () => undefined, files,
      });
      return (await su().query<{ status: string }>('select status from radcore.import_runs where id = $1', [runId])).rows[0]?.status;
    };
    const hits = async (name: string) => (await su().query<{ n: number }>(`select count(*)::int n from radcore.${HITS} where name = $1`, [name])).rows[0]?.n;
    const [x, y] = [`Zeta ${randomUUID().slice(0, 8)}`, `Eta ${randomUUID().slice(0, 8)}`];
    const f = await upload(`name,amount
${x},1
`);
    expect(await workOnce((await start(me, startOnce, f.id, false)).id)).toBe('checked');
    // Two commits queued before either ran both pass the start. In the job the second waits for the first's turn on the
    // step, then finds it committed: one writes, one is refused.
    const [c1, c2] = [await start(me, startOnce, f.id, true), await start(me, startOnce, f.id, true)];
    const one = workOnce(c1.id);
    await writing.promise;
    const two = workOnce(c2.id);
    await vi.waitFor(async () => expect((await su().query<{ n: number }>(`select count(*)::int n from pg_stat_activity
      where application_name = $1 and cardinality(pg_blocking_pids(pid)) > 0`, [APP])).rows[0]?.n).toBe(1), { timeout: 10_000, interval: 20 });
    gate.resolve();
    expect([await one, await two]).toEqual(['committed', 'refused']);
    expect(await hits(x)).toBe(1);
    // Once only: another file, clean on its own, is refused at the start.
    const g = await upload(`name,amount
${y},2
`);
    expect(await workOnce((await start(me, startOnce, g.id, false)).id)).toBe('checked');
    expect(await code(start(me, startOnce, g.id, true))).toBe('import_committed');
  });
});
