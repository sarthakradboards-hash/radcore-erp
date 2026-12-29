// RAD-162 (M5-16; ADR-009 §14 step 4; RC-038, GL-057) on PostgreSQL 16: the account balances, on made-up sheets (the
// repo is public: no real export, masked or not, is ever a fixture). A dry run lists every problem by row and column; a
// commit makes an opening-balances document for a second person to approve; rejecting it undoes the step's commit;
// approving posts one opening entry dated the day before the cut-over, each account on its side and Opening Balance
// Equity the difference, and the books check finds nothing wrong. In a database of its own (RAD-79's freshDatabase):
// its cut-over date and its commits are this file's alone. One test, in order, since each phase is the next's state.
import { randomUUID } from 'node:crypto';
import { moveLockForward, openFinancialYear } from '@radcore/lib-accounts';
import { decideApproval, defineImport, defineImportJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { checkBooks } from '@radcore/lib-service';
import { closeOpeningImport, openingApprovalSpec, openingBalanceAccountsPage, openingBalanceById, vyaparOpeningBalances, vyaparOpeningStock } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const HEADER = 'Account,Debit,Credit';

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the Vyapar account balances tests must run, not skip');
});

describe.skipIf(!adminUrl)('the Vyapar account balances step', { timeout: 120_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll).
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
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    // The opening stock step committed (a stand-in: its own tests are tools/vyapar-opening-stock.test.ts's), the
    // cut-over on 1 Dec, and the year.
    const { rows: [file] } = await q(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'import', $1, 'stock.csv', 'text/csv', 10, 'ready' from p returning id`, [`import/${randomUUID()}`]);
    await q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) select 'stock.vyapar-opening-stock', $1, true,
      'committed', repeat('0', 64), 0 from p`, [(file as { id: string } | undefined)?.id]);
    await q(`insert into radcore.settings (key, value) select 'accounts.cut_over_date', to_json('2026-12-01'::text) from p`);
    await as(system, (ctx) => openFinancialYear(ctx, '2026-11-01'));
    // A bank account under Bank with a code, the owner's capital and a loan.
    const ids = new Map<string, string>();
    const account = async (k: string, sql: string, values: unknown[]) => ids.set(k, first<{ id: string }>((await q(sql, values)).rows)?.id ?? '');
    await account('bank', `insert into radcore.accounts (name, type, parent_id, code) select 'Made-up current account', 'asset', a.id, 'B-1001'
      from radcore.accounts a, p where a.system_key = 'bank' returning id`, []);
    await account('capital', `insert into radcore.accounts (name, type) select 'Made-up capital', 'equity' from p returning id`, []);
    await account('loan', `insert into radcore.accounts (name, type) select 'Made-up loan', 'liability' from p returning id`, []);
    // Two floats whose names differ only by a no-break space: the database keys them apart, this step alike.
    await account('float', `insert into radcore.accounts (name, type) select 'Made-up float', 'asset' from p returning id`, []);
    await account('float2', `insert into radcore.accounts (name, type) select $1, 'asset' from p returning id`, ['Made-up float']);
    own.ids = ids;
    const people = new Map<string, Principal & { kind: 'user' }>();
    // The approver holds no cost:read: account balances aren't costs, so they don't need it.
    for (const [k, permissions] of [['importer', ['migration:write', 'reports:read']], ['approver', ['migration:approve']]] as const) {
      const { rows } = await q(`insert into radcore.users (email, display_name, role) select $1, $2, 'accounts' from p returning id`,
        [`${k}.${randomUUID()}@example.com`, k]);
      people.set(k, { kind: 'user', userId: first<{ id: string }>(rows)?.id ?? '', permissions: [...permissions] });
    }
    own.people = people;
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const [startRoute, getRoute] = defineImport(vyaparOpeningBalances);
  const job = defineImportJob([vyaparOpeningBalances]);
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
    await q(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status) select $1, 'import', $2, 'balances.csv',
      'text/csv', $3, 'ready' from p`, [fileId, key, text.length]);
    return fileId;
  };
  const queued = new Map<string, unknown>();
  const start = (p: Principal, fileId: string, commit: boolean) =>
    as(p, async (ctx) => (await startRoute?.service({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => {
      queued.set((input as { runId: string }).runId, input); } } }, { fileId, commit }, { before: undefined })) as { id: string });
  const run = async (p: Principal & { kind: 'user' }, fileId: string, commit: boolean) => {
    const { id: runId } = await start(p, fileId, commit);
    await job.handle({ input: queued.get(runId), by: `user:${p.userId}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(made(own.db), tx ?? WRITE, principal, jobId, w, files),
      load: async () => p, alert: async () => undefined, files,
    });
    return as(p, async (ctx) => getRoute?.service(ctx, { id: runId }, { before: undefined }) as Promise<{ status: string; rows: number | null;
      problems: { row: number; column: string; message: string }[] }>);
  };
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));
  const latest = async () => {
    const { rows: [doc] } = await su().query<{ id: string; status: string; number: string | null }>(
      "select id, status, number from radcore.opening_balances where kind = 'balances' order by created_at desc limit 1");
    const { rows: [request] } = await su().query<{ id: string; hash: string }>(`select id, version_digest hash from radcore.approvals
      where kind = 'opening-balances' and record_id = $1 and status = 'pending'`, [doc?.id]);
    return { doc, request };
  };
  const decide = (p: Principal, requestId: string, decision: 'approve' | 'reject', hash = '') =>
    as(p, (ctx) => decideApproval(ctx, openingApprovalSpec, requestId, decision === 'approve' ? { decision, versionHash: hash } : { decision, reason: 'Bank figure is wrong' }));

  it('checks, commits for approval, rejects and imports again, then posts the account balances once approved', async () => {
    const importer = who('importer');
    // Every problem by row and column. A title line above the header, as an export has.
    const bad = await upload(['Made-up balances export', HEADER,
      'Cash,25000,',
      'Made-up nothing,100,',
      'Debtors,5000,',
      'Stock in Hand,900,',
      'Opening Balance Equity,,100',
      'Made-up loan,100,100',
      'Made-up capital,,',
      'cash ,10,',
      'Made-up loan,-5,'].join('\n'));
    expect((await run(importer, bad, false)).problems).toEqual([{ row: 11, column: 'Debit', message: 'Write the amount on its own side, not below nothing' }]);
    const read = await upload([HEADER, 'Cash,25000,', 'Made-up nothing,100,', 'Debtors,5000,', 'Stock in Hand,900,', 'Opening Balance Equity,,100',
      'Made-up loan,100,100', 'Made-up capital,,', 'cash ,10,', 'made-up float,10,', 'TDS Payable,,100', 'TCS Payable,,100', 'TDS Receivable,,100'].join('\n'));
    expect((await run(importer, read, false)).problems).toEqual([
      { row: 3, column: 'Account', message: 'There’s no account with this code or name' },
      { row: 4, column: 'Account', message: 'A party’s balance comes in with its unpaid bills, not as an account’s' },
      { row: 5, column: 'Account', message: 'Stock in Hand comes from the opening stock step' },
      { row: 6, column: 'Account', message: 'Opening Balance Equity takes the difference itself: leave it out' },
      { row: 7, column: 'Credit', message: 'Write the balance as a debit or a credit, one of them' },
      { row: 8, column: 'Debit', message: 'Write the balance as a debit or a credit, one of them' },
      { row: 9, column: 'Account', message: 'This account is on another row: give it one row' },
      // Two accounts whose names key alike here (a no-break space): the name names neither (auditor-2 on #558).
      { row: 10, column: 'Account', message: 'Two accounts have this name: write its code instead' },
      { row: 11, column: 'Account', message: 'TDS on suppliers comes in with the TDS so far. Deposit salary TDS before the cut-over' },
      { row: 12, column: 'Account', message: 'Pay TCS before the cut-over and record it in Vyapar: RadCore can’t pay an opening balance' },
      { row: 13, column: 'Credit', message: 'TDS Receivable is owed to us: write it as a Debit' },
    ]);

    // A clean sheet, by code, by name in another case and with spaces, and a GST head: a document waiting for approval.
    const sheet = await upload([HEADER, ' cash ,"25,000",', 'B-1001,150000.50,', 'input igst,12000,', 'Made-up capital,,150000', 'Made-up loan,,30000', 'TDS Receivable,4400,'].join('\n'));
    expect(await run(importer, sheet, false)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(importer, sheet, true)).toMatchObject({ status: 'committed', rows: 6 });
    const one = await latest();
    expect(await as(importer, (ctx) => openingBalanceById(ctx, { id: one.doc?.id ?? '' }))).toMatchObject({ kind: 'balances', status: 'draft',
      businessDate: '2026-11-30', lines: 6, totals: { value: null, debit: '191400.50', credit: '180000.00', equity: '11400.50' } });
    const page = await as(importer, (ctx) => openingBalanceAccountsPage(ctx, { id: one.doc?.id ?? '', filter: {}, limit: 10 }));
    expect(page.items.map((l) => [l.lineNo, l.code, l.name, l.debit, l.credit])).toEqual([[1, null, 'Cash', '25000.00', '0.00'],
      [2, 'B-1001', 'Made-up current account', '150000.50', '0.00'], [3, null, 'Input IGST', '12000.00', '0.00'],
      [4, null, 'Made-up capital', '0.00', '150000.00'], [5, null, 'Made-up loan', '0.00', '30000.00'], [6, null, 'TDS Receivable', '4400.00', '0.00']]);
    expect(await code(start(importer, await upload(HEADER), false))).toBe('opening_pending');

    // Rejected: the step's commit is undone, and the same file imports again.
    await decide(who('approver'), one.request?.id ?? '', 'reject');
    expect(await run(importer, sheet, true)).toMatchObject({ status: 'committed' });
    const two = await latest();
    // Nor can the import be closed while account balances wait.
    expect(await code(as(who('approver'), (ctx) => closeOpeningImport(ctx)))).toBe('opening_pending');
    expect(await code(decide({ ...importer, permissions: ['migration:approve'] }, two.request?.id ?? '', 'approve', two.request?.hash))).toBe('own_request');
    // An account switched off since the import: its lines no longer fit, and nothing posts.
    await q('update radcore.accounts a set active = false from p where a.id = $1', [id('bank')]);
    expect(await code(decide(who('approver'), two.request?.id ?? '', 'approve', two.request?.hash))).toBe('opening_changed');
    await q('update radcore.accounts a set active = true from p where a.id = $1', [id('bank')]);

    // Approved, by someone without cost:read: one opening entry, each account on its side, the difference to equity.
    await decide(who('approver'), two.request?.id ?? '', 'approve', two.request?.hash);
    const posted = await latest();
    expect(posted.doc?.status).toBe('posted');
    expect(posted.doc?.number).toMatch(/^OB/);
    const { rows: entry } = await su().query<{ account: string; debit: string; credit: string }>(`select a.name account, l.debit::text, l.credit::text
      from radcore.journal_entries e join radcore.journal_lines l on l.entry_id = e.id join radcore.accounts a on a.id = l.account_id
      where e.source_table = 'opening_balances' and e.kind = 'opening' and e.business_date = '2026-11-30' order by a.name`);
    expect(entry).toEqual([
      { account: 'Cash', debit: '25000.00', credit: '0.00' }, { account: 'Input IGST', debit: '12000.00', credit: '0.00' },
      { account: 'Made-up capital', debit: '0.00', credit: '150000.00' }, { account: 'Made-up current account', debit: '150000.50', credit: '0.00' },
      { account: 'Made-up loan', debit: '0.00', credit: '30000.00' }, { account: 'Opening Balance Equity', debit: '0.00', credit: '11400.50' },
      { account: 'TDS Receivable', debit: '4400.00', credit: '0.00' }]);
    expect(await code(start(importer, await upload(HEADER), false))).toBe('opening_posted');
    // The books check finds nothing wrong (auditor-2 on #553).
    expect((await as(system, (ctx) => checkBooks(ctx, {}))).problems).toEqual([]);
    // An ordinary period lock is not the close: what's posted still says so, and a step not yet done says the books are locked.
    await as(system, (ctx) => moveLockForward(ctx, { through: '2026-11-30', reason: 'Month end' }));
    expect(await code(start(importer, await upload(HEADER), false))).toBe('opening_posted');
    const [startStock] = defineImport(vyaparOpeningStock);
    expect(await code(as(importer, async (ctx) => startStock?.service(ctx, { fileId: await upload(HEADER), commit: false }, { before: undefined }))))
      .toBe('period_locked');
  });
});
