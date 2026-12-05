// RAD-162 (M5-16; ADR-009 §14, ADR-010 §7; the architect on #558) on PostgreSQL 16: the GST credit brought forward at
// the cut-over. The month before it is filed from Vyapar, so its carried credit is what the posted account-balances
// opening brought in on each Input GST head; the first 3B after the cut-over starts from it, and the books still agree.
// The cut-over is the 1st of a month. In a database of its own (RAD-79's freshDatabase), on a made-up sheet.
import { randomUUID } from 'node:crypto';
import { CUT_OVER_DATE, openFinancialYear } from '@radcore/lib-accounts';
import { gstr3bOf } from '@radcore/lib-gst';
import { decideApproval, defineImport, defineImportJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { checkBooks } from '@radcore/lib-service';
import { openingApprovalSpec, vyaparOpeningBalances } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;

it('takes a cut-over date only on the 1st of a month', () => {
  expect(['2026-12-01', '2026-12-15', null].map((d) => CUT_OVER_DATE.schema.safeParse(d).success)).toEqual([true, false, true]);
});

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the opening GST credit tests must run, not skip');
});

describe.skipIf(!adminUrl)('the GST credit brought forward at the cut-over', { timeout: 120_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll).
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>;
    people?: Map<string, Principal & { kind: 'user' }> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const q = (text: string, values: unknown[] = []) => made(own.su).query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), WRITE, p, randomUUID(), fn);
  const system: Principal = { kind: 'user', userId: randomUUID(), permissions: [] };
  const who = (k: string) => made(made(own.people).get(k));

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    // The opening stock step committed (a stand-in), the cut-over on 1 Dec, the year, and the owner's capital.
    const { rows: [file] } = await q(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'import', $1, 'stock.csv', 'text/csv', 10, 'ready' from p returning id`, [`import/${randomUUID()}`]);
    await q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) select 'stock.vyapar-opening-stock', $1, true,
      'committed', repeat('0', 64), 0 from p`, [(file as { id: string } | undefined)?.id]);
    await q(`insert into radcore.settings (key, value) select 'accounts.cut_over_date', to_json('2026-12-01'::text) from p`);
    await as(system, (ctx) => openFinancialYear(ctx, '2026-11-01'));
    await q(`insert into radcore.accounts (name, type) select 'Made-up capital', 'equity' from p`);
    const people = new Map<string, Principal & { kind: 'user' }>();
    for (const [k, permissions] of [['importer', ['migration:write']], ['approver', ['migration:approve']]] as const) {
      const { rows } = await q(`insert into radcore.users (email, display_name, role) select $1, $2, 'accounts' from p returning id`,
        [`${k}.${randomUUID()}@example.com`, k]);
      people.set(k, { kind: 'user', userId: (rows[0] as { id: string } | undefined)?.id ?? '', permissions: [...permissions] });
    }
    own.people = people;
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const [startRoute] = defineImport(vyaparOpeningBalances);
  const job = defineImportJob([vyaparOpeningBalances]);
  const stored = new Map<string, string>();
  const files: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined, verifyUpload: async () => ({ size: 0, contentType: '' }),
    presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const queued = new Map<string, unknown>();
  /** A sheet dry run, then committed, as the API and the worker would. */
  async function commit(p: Principal & { kind: 'user' }, text: string) {
    const fileId = randomUUID();
    stored.set(`import/${fileId}`, text);
    await q(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status) select $1, 'import', $2, 'balances.csv',
      'text/csv', $3, 'ready' from p`, [fileId, `import/${fileId}`, text.length]);
    for (const go of [false, true]) {
      const { id } = await as(p, async (ctx) => (await startRoute?.service({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => {
        queued.set((input as { runId: string }).runId, input); } } }, { fileId, commit: go }, { before: undefined })) as { id: string });
      await job.handle({ input: queued.get(id), by: `user:${p.userId}` }, randomUUID(), {
        open: (principal, jobId, w, tx) => runInTransaction(made(own.db), tx ?? WRITE, principal, jobId, w, files),
        load: async () => p, alert: async () => undefined, files,
      });
    }
  }

  it('starts the first 3B after the cut-over from the opening Input GST, head by head, and the books agree', async () => {
    // Before any opening: the first 3B carries nothing in.
    const before = await as(system, (ctx) => gstr3bOf(ctx, { month: '2026-12' }));
    expect(before.t61.creditAvailable).toMatchObject({ igst: '0.00', cgst: '0.00', sgst: '0.00' });

    // The portal's credit ledger after November's filing from Vyapar: 100.00 IGST, 50.00 CGST and 50.00 SGST.
    await commit(who('importer'), ['Account,Debit,Credit', 'Input IGST,100,', 'Input CGST,50,', 'Input SGST,50,', 'Made-up capital,,200'].join('\n'));
    const { rows: [request] } = await made(own.su).query<{ id: string; hash: string }>(`select id, version_digest hash from radcore.approvals
      where kind = 'opening-balances' and status = 'pending'`);
    await as(who('approver'), (ctx) => decideApproval(ctx, openingApprovalSpec, request?.id ?? '', { decision: 'approve', versionHash: request?.hash ?? '' }));

    // December's 3B brings it forward, and with nothing to set off carries it on whole.
    const first = await as(system, (ctx) => gstr3bOf(ctx, { month: '2026-12' }));
    expect(first.t61.creditAvailable).toMatchObject({ igst: '100.00', cgst: '50.00', sgst: '50.00', cess: '0.00' });
    expect(first.t61.carried).toMatchObject({ igst: '100.00', cgst: '50.00', sgst: '50.00', cess: '0.00' });
    // November's own 3B (filed from Vyapar) doesn't: the opening is its carried figure, not its brought-forward.
    expect((await as(system, (ctx) => gstr3bOf(ctx, { month: '2026-11' }))).t61.creditAvailable).toMatchObject({ igst: '0.00' });
    expect((await as(system, (ctx) => checkBooks(ctx, {}))).problems).toEqual([]);
  });
});
