// The Vyapar open documents step's world (RAD-166), for the tests that start from imported documents: a database of its
// own, its cut-over 1 April 2026, a customer and a supplier, an importer, and the step run as the API and worker run it.
import { randomUUID } from 'node:crypto';
import { openFinancialYear, vyaparOpenDocuments, vyaparTds } from '@radcore/lib-accounts';
import { defineImport, defineImportJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { freshDatabase } from './test-database.ts';

export const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
// The day the money moves here: after the cut-over and already past, whenever this runs.
export const ON = '2026-05-01';
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
export const HEADER = 'Type,Party,Number,Date,Due Date,Place of Supply,GST Rate,Taxable,Tax,Unpaid';

/** A database of this block's own, ready for the step, which commits only once. */
export function openDocumentsWorld() {
  // Its database (RC-222: no shared `let` but this one, set once in beforeAll).
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; ids?: Map<string, string>;
    people?: Map<string, Principal & { kind: 'user' }> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  const id = (k: string) => made(own.ids).get(k) ?? '';
  const who = (k: string) => made(made(own.people).get(k));
  const q = (text: string, values: unknown[] = []) => su().query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), WRITE, p, randomUUID(), fn);
  const system: Principal = { kind: 'user', userId: randomUUID(), permissions: [] };
  const first = <T>(rows: readonly unknown[]) => rows[0] as T | undefined;

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    // The account balances step committed (a stand-in: tools/vyapar-opening-balances.test.ts's), a 1 April cut-over
    // and both years.
    const { rows: [file] } = await q(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'import', $1, 'balances.csv', 'text/csv', 10, 'ready' from p returning id`, [`import/${randomUUID()}`]);
    await q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) select 'accounts.vyapar-opening-balances', $1, true,
      'committed', repeat('0', 64), 0 from p`, [(file as { id: string } | undefined)?.id]);
    await q(`insert into radcore.settings (key, value) select 'accounts.cut_over_date', to_json('2026-04-01'::text) from p`);
    await as(system, async (ctx) => { await openFinancialYear(ctx, '2026-03-31'); await openFinancialYear(ctx, ON); });
    const ids = new Map<string, string>();
    for (const [k, name, customer, supplier] of [['ravi', 'Made-up Ravi', true, false], ['parts', 'Made-up Parts Co', false, true]] as const) {
      const { rows } = await q(`insert into radcore.parties (name, customer, supplier, state_code) select $1, $2, $3, '29' from p returning id`,
        [name, customer, supplier]);
      ids.set(k, first<{ id: string }>(rows)?.id ?? '');
    }
    own.ids = ids;
    const people = new Map<string, Principal & { kind: 'user' }>();
    const { rows } = await q(`insert into radcore.users (email, display_name, role) select $1, 'importer', 'accounts' from p returning id`,
      [`importer.${randomUUID()}@example.com`]);
    people.set('importer', { kind: 'user', userId: first<{ id: string }>(rows)?.id ?? '',
      permissions: ['migration:write', 'reports:read', 'payments:write', 'receivables:read'] });
    own.people = people;
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const job = defineImportJob([vyaparOpenDocuments, vyaparTds]);
  const stored = new Map<string, string>();
  const files: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined, verifyUpload: async () => ({ size: 0, contentType: '' }),
    presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const upload = async (text: string) => {
    const fileId = randomUUID();
    const key = `import/${fileId}`;
    stored.set(key, text);
    await q(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status) select $1, 'import', $2, 'open.csv',
      'text/csv', $3, 'ready' from p`, [fileId, key, text.length]);
    return fileId;
  };
  const queued = new Map<string, unknown>();
  const start = (p: Principal, fileId: string, commit: boolean, step = vyaparOpenDocuments) =>
    as(p, async (ctx) => (await defineImport(step)[0]?.service({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => {
      queued.set((input as { runId: string }).runId, input); } } }, { fileId, commit }, { before: undefined })) as { id: string });
  /** `written` holds the job's transaction open before it commits: how a close is run at the same time. */
  const handle = (p: Principal & { kind: 'user' }, runId: string, written?: () => Promise<void>) =>
    job.handle({ input: queued.get(runId), by: `user:${p.userId}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(made(own.db), tx ?? WRITE, principal, jobId, async (ctx) => {
        const done = await w(ctx);
        await written?.();
        return done;
      }, files),
      load: async () => p, alert: async () => undefined, files,
    });
  const result = (p: Principal, runId: string, step = vyaparOpenDocuments) => as(p, async (ctx) => defineImport(step)[1]?.service(ctx, { id: runId }, { before: undefined }) as Promise<{
    status: string; rows: number | null; problems: { row: number; column: string; message: string }[] }>);
  const run = async (p: Principal & { kind: 'user' }, fileId: string, commit: boolean, written?: () => Promise<void>, step = vyaparOpenDocuments) => {
    const { id: runId } = await start(p, fileId, commit, step);
    await handle(p, runId, written);
    return result(p, runId, step);
  };
  return { su, id, who, q, as, system, first, start, handle, result, run, upload };
}
