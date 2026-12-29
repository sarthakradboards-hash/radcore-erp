// RAD-166 (M5-17; ADR-009 §4, §14) on PostgreSQL 16: the year's TDS so far from Vyapar, on made-up sheets. A dry run
// lists every problem by row and column; a commit writes the deductions, posts only the undeposited ones to TDS
// Payable, offers only those for deposit, and the books check finds nothing wrong. In a database of its own (RAD-79).
import { randomUUID } from 'node:crypto';
import { bookTds, depositTds, openFinancialYear, tdsDeductionsPage, vyaparTds } from '@radcore/lib-accounts';
import { defineImport, defineImportJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { checkBooks } from '@radcore/lib-service';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const HEADER = 'Party,Section,Date,Base,Rate,Amount,Deposited';

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the Vyapar TDS tests must run, not skip');
});

describe.skipIf(!adminUrl)('the Vyapar TDS step', { timeout: 120_000 }, () => {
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
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    // The account balances step committed (a stand-in), a 1 December cut-over, and its year.
    const { rows: [file] } = await q(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'import', $1, 'balances.csv', 'text/csv', 10, 'ready' from p returning id`, [`import/${randomUUID()}`]);
    await q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) select 'accounts.vyapar-opening-balances', $1, true,
      'committed', repeat('0', 64), 0 from p`, [(file as { id: string } | undefined)?.id]);
    await q(`insert into radcore.settings (key, value) select 'accounts.cut_over_date', to_json('2026-12-01'::text) from p`);
    await as(system, (ctx) => openFinancialYear(ctx, '2026-11-01'));
    await q(`insert into radcore.parties (name, supplier, state_code) select 'Made-up Contractor', true, '29' from p`);
    // A person by its PAN's 4th letter, and a party that only buys.
    await q(`insert into radcore.parties (name, supplier, customer, state_code, pan) select 'Made-up Person', true, false, '29', 'ABCPE1234F' from p
      union all select 'Made-up Buyer', false, true, '29', null from p`);
    const { rows: [section] } = await q('select code from radcore.tds_sections, p order by code limit 1');
    own.ids = new Map([['section', first<{ code: string }>([section])?.code ?? '']]);
    const { rows } = await q(`insert into radcore.users (email, display_name, role) select $1, 'importer', 'accounts' from p returning id`,
      [`importer.${randomUUID()}@example.com`]);
    own.people = new Map([['importer', { kind: 'user', userId: first<{ id: string }>(rows)?.id ?? '', permissions: ['migration:write', 'tds:read'] }]]);
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const [startRoute, getRoute] = defineImport(vyaparTds);
  const job = defineImportJob([vyaparTds]);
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
    await q(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status) select $1, 'import', $2, 'tds.csv',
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
  it('checks, writes the deductions and owes only the undeposited ones', async () => {
    const importer = who('importer');
    const line = (date: string, base: string, amount: string, deposited: string, party = 'Made-up Contractor', section = id('section')) =>
      `${party},${section},${date},${base},1,${amount},${deposited}`;
    const bad = await upload([HEADER, line('15-03-2026', '100', '1', 'Yes'), line('15-05-2026', '100', '101', 'No', 'Made-up Nobody', 'NOPE')].join('\n'));
    expect((await run(importer, bad, false)).problems).toEqual([
      { row: 2, column: 'Date', message: 'Write a date from 2026-04-01 to 2026-11-30' },
      { row: 3, column: 'Party', message: 'There’s no party with this name: import the parties first' },
      { row: 3, column: 'Section', message: 'There’s no TDS section with this code' },
      { row: 3, column: 'Amount', message: 'More than its base' },
    ]);
    const person = (date: string, base: string, amount: string, deposited: string, section = '194C-I', rate = '1') =>
      `Made-up Person,${section},${date},${base},${rate},${amount},${deposited}`;
    const worse = await upload([HEADER, person('10-04-2026', '28000', '0', '', '194C-I', '0'), person('11-04-2026', '25000', '250', ''),
      person('12-04-2026', '40000', '0', '', '194C-O'), line('13-04-2026', '100', '1', 'No', 'Made-up Buyer')].join('\n'));
    expect((await run(importer, worse, false)).problems).toEqual([
      { row: 2, column: 'Rate', message: 'Write the section’s rate, even when nothing was deducted' },
    ]);
    const next = await upload([HEADER, person('11-04-2026', '25000', '250', ''), person('12-04-2026', '40000', '0', '', '194C-O'),
      line('13-04-2026', '100', '1', 'No', 'Made-up Buyer')].join('\n'));
    expect((await run(importer, next, false)).problems).toEqual([
      { row: 2, column: 'Deposited', message: 'Write Yes or No: has this been paid to the government?' },
      { row: 3, column: 'Section', message: 'This section is for payees other than individuals' },
      { row: 4, column: 'Party', message: 'This party isn’t a supplier' },
    ]);
    expect((await run(importer, await upload([HEADER, person('11-04-2026', '40000', '4000', 'No')].join('\n')), false)).problems).toEqual([
      { row: 2, column: 'Amount', message: 'This payee’s deductions under the section come to 4000.00, more than the 400.00 its bases allow' },
    ]);
    // Under the limits nothing was deducted on the first two, and a blank then passes.
    const sheet = await upload([HEADER, line('15-05-2026', '50000', '500', 'Yes'), line('15-11-2026', '20000', '200', 'No'),
      person('10-04-2026', '28000', '0', ''), person('11-04-2026', '25000', '0', ''), person('12-04-2026', '40000', '400', 'Yes')].join('\n'));
    expect(await run(importer, sheet, false)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(importer, sheet, true)).toMatchObject({ status: 'committed', rows: 5 });
    const { rows: owed } = await su().query<{ v: string }>(`select sum(l.credit - l.debit)::text v from radcore.journal_lines l
      join radcore.accounts a on a.id = l.account_id where a.system_key = 'tds_payable'`);
    expect(owed).toEqual([{ v: '200.00' }]);
    const list = (open?: true) => as(importer, (ctx) => tdsDeductionsPage(ctx, { filter: open === undefined ? {} : { open }, limit: 10 }));
    expect((await list()).items.map((d) => [d.amount, d.deposited])).toEqual([['200.00', false], ['500.00', true], ['400.00', true], ['0.00', false], ['0.00', false]]);
    expect((await list(true)).items.map((d) => d.amount)).toEqual(['200.00']);
    // As at any date: before the day the imported TDS is posted, on it, and today's.
    for (const asAt of ['2026-11-29', '2026-11-30', undefined]) {
      expect((await as(system, (ctx) => checkBooks(ctx, asAt === undefined ? {} : { asAt }))).problems).toEqual([]);
    }
    // The catch-up keeps the imported rows' rates: the year's 103,000 at 1%, less the 400 already deducted.
    const payee = first<{ id: string }>((await q("select id from radcore.parties, p where name = 'Made-up Person'")).rows)?.id ?? '';
    const individual = first<{ id: string }>((await q("select id from radcore.tds_sections, p where code = '194C-I'")).rows)?.id ?? '';
    const booked = await as(system, (ctx) => bookTds(ctx, { table: 'expenses', id: randomUUID(), partyId: payee, businessDate: '2026-12-10' },
      [{ lineId: randomUUID(), sectionId: individual, base: '10000', payable: '10000', path: [] }]));
    expect(booked.total).toBe('630.00');
    // Deposits: a row Vyapar paid is refused, an imported owed one deposits.
    const bank = first<{ id: string }>((await q("select id from radcore.accounts, p where system_key = 'bank'")).rows)?.id ?? '';
    const rows = (await list()).items;
    const deposit = (deducted: string) => as(importer, (ctx) => depositTds(ctx, { businessDate: '2026-12-01', challanNumber: 'C12345', bsrCode: '0510002',
      accountId: bank, deductionIds: [rows.find((d) => d.amount === deducted)?.id ?? ''] }));
    await expect(deposit('500.00')).rejects.toMatchObject({ code: 'already_deposited' });
    await deposit('200.00');
    expect((await list(true)).items.map((d) => d.amount)).toEqual(['630.00']);
    // Committed once: another file is refused before it's read.
    const other = await upload(HEADER);
    for (const commit of [false, true]) {
      expect(await start(importer, other, commit).then(() => 'ok', (e: unknown) => (e as { code?: string }).code)).toBe('import_committed');
    }
  });
});
