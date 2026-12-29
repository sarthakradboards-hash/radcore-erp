// RAD-166 (M5-17; ADR-009 §14, RC-120) on PostgreSQL 16: Vyapar's open documents, on made-up sheets (the repo is public:
// no real export, masked or not, is ever a fixture). A dry run lists every problem by row and column, the totals
// included; a commit posts each document at once, dated the day before the cut-over, against Opening Balance Equity;
// an opening invoice is then chased and paid, and an advance applied; the books check finds nothing wrong.
// In a database of its own (RAD-79's freshDatabase): its cut-over date and its commits are this file's alone.
import { randomUUID } from 'node:crypto';
import { allocatePayment, applyCredit, openFinancialYear, openingDocumentById, openingDocumentsPage, partyReceivable, partyStatement, recordPayment, vyaparOpenDocuments, vyaparTds, JOURNAL_SERIES } from '@radcore/lib-accounts';
import { defineImport, defineImportJob, holdSeries, uncommitImport, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addBill, changeBill, dropBill, postBillNow } from '@radcore/lib-purchasing';
import { closeOpeningImport } from '@radcore/lib-stock';
import { type Money } from '@radcore/lib-common';
import { checkBooks } from '@radcore/lib-service';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
// The day the money moves here: after the cut-over and already past, whenever this runs.
const ON = '2026-05-01';
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const HEADER = 'Type,Party,Number,Date,Due Date,Place of Supply,GST Rate,Taxable,Tax,Unpaid';

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the Vyapar open documents tests must run, not skip');
});

/** A database of this block's own, ready for the step, which commits only once. */
function world() {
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

describe.skipIf(!adminUrl)('the Vyapar open documents step', { timeout: 120_000 }, () => {
  const { su, id, who, q, as, system, first, start, run, upload } = world();
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));
  const inv = (rate: string, taxable: string, tax: string, o: { number?: string; party?: string; unpaid?: string } = {}) =>
    `Invoice,${o.party ?? 'Made-up Ravi'},${o.number ?? 'VY-7'},15-02-2026,15-03-2026,29,${rate},${taxable},${tax},${o.unpaid ?? '1000'}`;

  it('lists every problem, ties out, posts each document, then pays, chases and applies an advance', async () => {
    const importer = who('importer');
    const bad = await upload([HEADER, inv('18', '500', '90'), inv('18', '500', '90'), inv('5', '100', '5', { unpaid: '999' }),
      inv('18', '10', '1.80', { number: 'VY-8', party: 'Made-up Nobody', unpaid: '10' }), inv('18', '10', '1.80', { number: 'VY-9', party: 'Made-up Parts Co', unpaid: '10' }),
      'Advance received,Made-up Ravi,R-1,15-04-2026,,,,,,100', 'Bill,Made-up Parts Co,B-1,15-02-2026,10-02-2026,29,18,100,18,500',
      'Bill,Made-up Parts Co,B-2,15-02-2026,15-03-2026,29,18,1000.50,180.09,1182'].join('\n'));
    expect((await run(importer, bad, false)).problems).toEqual([
      { row: 3, column: 'GST Rate', message: 'Give each rate one row' },
      { row: 4, column: 'Unpaid', message: 'Write the same Unpaid on each of this document’s rows' },
      { row: 5, column: 'Party', message: 'There’s no party with this name: import the parties first' },
      { row: 6, column: 'Party', message: 'This party isn’t a customer' },
      { row: 7, column: 'Date', message: 'Write a date before the cut-over (on or before 2026-03-31)' },
      { row: 8, column: 'Due Date', message: 'The due date isn’t before the date' },
      { row: 8, column: 'Unpaid', message: 'More than the 118.00 billed' },
      { row: 9, column: 'Unpaid', message: 'More than the 1180.59 billed' },
    ]);
    const sheet = (debtors: string) => [HEADER, inv('18', '1000', '180', { unpaid: '1000' }), inv('5', '100', '5'),
      'Advance received,Made-up Ravi,R-1,20-03-2026,,,,,,300', 'Bill,Made-up Parts Co,B-1,15-02-2026,15-03-2026,29,18,1000,180,1180',
      'Advance paid,Made-up Parts Co,P-1,15-02-2026,,,,,,80', `Debtors total,,,,,,,,,${debtors}`, 'Creditors total,,,,,,,,,2399',
      'Bill,Made-up Parts Co,1,15-02-2025,15-03-2025,29,18,1000.50,180.09,1181', 'Bill,Made-up Parts Co,1,15-05-2025,15-06-2025,29,18,100,18,118'].join('\n');
    expect((await run(importer, await upload(sheet('900')), false)).problems).toEqual([
      { row: 7, column: 'Unpaid', message: 'The totals differ: the documents here add up to 700.00' }]);
    const good = await upload(sheet('700'));
    expect(await run(importer, good, false)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(importer, good, true)).toMatchObject({ status: 'committed', rows: 9, problems: [] });
    // Once only: another file is refused at its check, not told its rows are ready.
    const other = await upload(sheet('700') + '\n');
    for (const commit of [false, true]) expect(await code(start(importer, other, commit))).toBe('import_committed');

    // Each document its own opening entry, dated the day before the cut-over, its unpaid amount only.
    const { rows: entries } = await su().query<{ t: string; d: string; c: string }>(`select e.source_table t, sum(l.debit)::text d, sum(l.credit)::text c
      from radcore.journal_entries e join radcore.journal_lines l on l.entry_id = e.id
      where e.kind = 'opening' and e.business_date = '2026-03-31' group by 1 order by 1`);
    expect(entries).toEqual([['opening_bills', '2479.00'], ['opening_invoices', '1000.00'], ['opening_payments', '80.00'], ['opening_receipts', '300.00']]
      .map(([t, v]) => ({ t, d: v, c: v })));

    const page = await as(importer, (ctx) => openingDocumentsPage(ctx, { filter: {}, limit: 10 }));
    expect(page.items.map((x) => [x.type, x.number, x.amount, x.open]).sort()).toEqual([['bill', '1', null, null], ['bill', '1', null, null], ['bill', 'B-1', null, null],
      ['invoice', 'VY-7', '1000.00', '1000.00'], ['payment', 'P-1', '80.00', '80.00'], ['receipt', 'R-1', '300.00', '300.00']]);
    // Newest first and a day's documents by number; a page of one at a time misses and repeats nothing.
    expect(page.items.map((x) => x.number)).toEqual(['R-1', 'B-1', 'P-1', 'VY-7', '1', '1']);
    const walked: string[] = [];
    for (let after: string | undefined, more = true; more;) {
      const one = await as(importer, (ctx) => openingDocumentsPage(ctx, { filter: {}, limit: 1, ...(after === undefined ? {} : { after }) }));
      walked.push(...one.items.map((x) => x.id));
      after = one.next ?? undefined;
      more = one.next !== null;
    }
    expect(walked).toEqual(page.items.map((x) => x.id));
    // A bill's amounts are costs: shown only with cost:read.
    const bill = page.items.find((x) => x.number === 'B-1')?.id ?? '';
    const seeing = { ...importer, permissions: [...importer.permissions, 'cost:read'] };
    expect(await as(importer, (ctx) => openingDocumentById(ctx, { type: 'bill', id: bill }))).toMatchObject({ amount: null, open: null,
      lines: [{ taxable: null, tax: null }] });
    expect(await as(seeing, (ctx) => openingDocumentById(ctx, { type: 'bill', id: bill }))).toMatchObject({ amount: '1180.00', open: '1180.00',
      lines: [{ taxable: '1000.00', tax: '180.00' }] });
    const invoice = page.items.find((x) => x.type === 'invoice')?.id ?? '';
    const receipt = page.items.find((x) => x.type === 'receipt')?.id ?? '';
    // Chased: an open bill by Vyapar's number and due date.
    const owed = () => as(importer, (ctx) => partyStatement(ctx, { id: id('ravi'), from: '2026-01-01', to: ON }));
    expect((await owed()).openBills).toMatchObject([{ table: 'opening_invoices', documentNumber: 'VY-7', date: '2026-02-15', due: '2026-03-15',
      open: '1000.00', overdue: true }]);
    // Paid, and the advance applied.
    const cash = first<{ id: string }>((await q("select id from radcore.accounts, p where system_key = 'cash'")).rows)?.id ?? '';
    const paid = await as(importer, (ctx) => recordPayment(ctx, { kind: 'receipt', partyId: id('ravi'), businessDate: ON, amount: '600.00' as Money, accountId: cash }));
    await as(importer, (ctx) => allocatePayment(ctx, { id: paid.id, businessDate: ON, lines: [{ documentTable: 'opening_invoices', documentId: invoice, amount: '600.00' as Money }] }));
    await as(importer, (ctx) => applyCredit(ctx, { creditTable: 'opening_receipts', creditId: receipt, documentTable: 'opening_invoices', documentId: invoice,
      amount: '300.00' as Money, businessDate: ON }));
    const one = await as(importer, (ctx) => openingDocumentById(ctx, { type: 'invoice', id: invoice }));
    expect(one).toMatchObject({ settled: '900.00', open: '100.00', placeOfSupply: '29',
      lines: [{ gstRate: '18', taxable: '1000.00', tax: '180.00' }, { gstRate: '5', taxable: '100.00', tax: '5.00' }] });
    expect((await as(importer, (ctx) => openingDocumentById(ctx, { type: 'receipt', id: receipt })))).toMatchObject({ settled: '300.00', open: '0.00' });
    expect((await owed()).openBills).toMatchObject([{ open: '100.00' }]);
    expect((await as(system, (ctx) => checkBooks(ctx, {}))).problems).toEqual([]);
  });
});

describe.skipIf(!adminUrl)('closing the opening import, with nothing owed', { timeout: 120_000 }, () => {
  const { su, who, q, as, system, run, upload } = world();
  const standIn = (step: string) => q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows)
    select $1, (select id from radcore.files limit 1), true, 'committed', repeat('0', 64), 0 from p`, [step]);
  const closed = (e: unknown) => (e as { message?: string }).message;
  const close = () => as(system, (ctx) => closeOpeningImport(ctx)).then(() => 'closed', closed);
  /** The close would succeed now: run, then rolled back. */
  const closable = () => as(system, async (ctx) => {
    await closeOpeningImport(ctx);
    throw new Error('closable');
  }).then(() => 'closed', closed);

  it('is refused until every step is in; two zero totals and a header-only TDS file count', async () => {
    // Only the account balances are in (world()'s stand-in).
    expect(await close()).toBe('Import these before closing: opening stock, open documents, TDS so far');
    await standIn('stock.vyapar-opening-stock');
    expect(await close()).toBe('Import these before closing: open documents, TDS so far');
    // No TDS to bring in: the header row alone puts that on record.
    const none = await upload('Party,Section,Date,Base,Rate,Amount,Deposited');
    expect(await run(who('importer'), none, false, undefined, vyaparTds)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(who('importer'), none, true, undefined, vyaparTds)).toMatchObject({ status: 'committed', rows: 0, problems: [] });
    expect(await close()).toBe('Import these before closing: open documents');

    const file = await upload([HEADER, 'Debtors total,,,,,,,,,0', 'Creditors total,,,,,,,,,0'].join('\n'));
    expect(await run(who('importer'), file, false)).toMatchObject({ status: 'checked', problems: [] });
    // A close while the commit is writing waits for it, then succeeds.
    const written = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const committing = run(who('importer'), file, true, async () => { written.resolve(); await release.promise; });
    await written.promise;
    const early = closable();
    await expect.poll(async () => (await su().query(`select 1 from pg_locks where locktype = 'advisory' and not granted
      and database = (select oid from pg_database where datname = current_database())`)).rowCount).toBe(1);
    release.resolve();
    expect(await committing).toMatchObject({ status: 'committed', rows: 2, problems: [] });
    expect(await early).toBe('closable');
    expect((await su().query('select 1 from radcore.journal_entries')).rows).toEqual([]);

    // An earlier step turned down after the later ones went in is missing again.
    for (const [step, name] of [['stock.vyapar-opening-stock', 'opening stock'], ['accounts.vyapar-opening-balances', 'account balances'],
      ['accounts.vyapar-tds', 'TDS so far']] as const) {
      await as(system, (ctx) => uncommitImport(ctx, step, 'Turned down'));
      expect(await close()).toBe(`Import these before closing: ${name}`);
      await standIn(step);
    }
    expect(await close()).toBe('closed');
  });
});

describe.skipIf(!adminUrl)('the credit check on opening invoices', { timeout: 120_000 }, () => {
  const { su, id, who, q, as, system, first, run, upload } = world();

  it('goes by Vyapar’s dates: which invoice a payment covers, and when the rest are due', async () => {
    const { rows: [meena] } = await q(`insert into radcore.parties (name, customer, state_code) select 'Made-up Meena', true, '29' from p returning id`);
    // The newer invoice comes first in the sheet, so it's posted first.
    const line = (party: string, number: string, date: string, due: string) => `Invoice,${party},${number},${date},${due},29,18,100,18,100`;
    const file = await upload([HEADER, line('Made-up Ravi', 'B', '01-02-2026', '10-02-2026'), line('Made-up Ravi', 'A', '01-01-2026', '30-04-2026'),
      line('Made-up Meena', 'C', '01-03-2026', '15-06-2026'), 'Debtors total,,,,,,,,,300', 'Creditors total,,,,,,,,,0'].join('\n'));
    expect(await run(who('importer'), file, false)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(who('importer'), file, true)).toMatchObject({ status: 'committed' });
    const owes = (party: string) => as(system, (ctx) => partyReceivable(ctx, party, ON, 0));
    expect(await owes(first<{ id: string }>([meena])?.id ?? '')).toEqual({ outstanding: '100.00', oldestUnpaid: '2026-03-01', oldestDue: '2026-06-15' });
    expect(await owes(id('ravi'))).toEqual({ outstanding: '200.00', oldestUnpaid: '2026-01-01', oldestDue: '2026-02-10' });
    const cash = first<{ id: string }>((await su().query("select id from radcore.accounts where system_key = 'cash'")).rows)?.id ?? '';
    await as(who('importer'), (ctx) => recordPayment(ctx, { kind: 'receipt', partyId: id('ravi'), businessDate: ON, amount: '100.00' as Money, accountId: cash }));
    expect(await owes(id('ravi'))).toEqual({ outstanding: '100.00', oldestUnpaid: '2026-02-01', oldestDue: '2026-02-10' });
  });
});

describe.skipIf(!adminUrl)('a supplier’s bill number across opening bills and purchase bills', { timeout: 120_000 }, () => {
  const { su, id, who, q, as, system, first, start, handle, result, run, upload } = world();
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));
  const clerk = () => ({ ...who('importer'), permissions: ['bills:write', 'cost:read'] });
  const draft = (number: string, date = '2026-02-01', supplierId = id('parts')) => ({ supplierId, businessDate: ON, supplierInvoiceNumber: number,
    supplierInvoiceDate: date, supplierGstin: null, statedTotal: '118.00' as Money, fileId: null, notes: null,
    lines: [{ kind: 'charge' as const, charge: 'freight' as const, description: 'Freight', hsn: '9965', amount: '100.00' as Money }] });
  const add = (...o: Parameters<typeof draft>) => as(clerk(), (ctx) => addBill(ctx, draft(...o)));
  const row = (number: string) => `Bill,Made-up Parts Co,${number},15-02-2026,15-03-2026,29,18,100,18,118`;
  const taken = (at: number) => ({ row: at, column: 'Number',
    message: 'This bill is already entered as a purchase bill: cancel it, or delete it if it’s a draft, then import again' });

  it('is refused whichever comes first: drafts count, cancelled bills, other suppliers and other years don’t', async () => {
    const importer = who('importer');
    const spares = first<{ id: string }>((await q(`insert into radcore.parties (name, supplier, state_code) select 'Made-up Spares Co', true, '29'
      from p returning id`)).rows)?.id ?? '';
    const { id: entered } = await add(' b-1 ');
    const { id: cancelled } = await add('B-2');
    // Cancelled as cancelBillNow leaves one, without posting it first.
    const c = await su().connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("set local session_replication_role = 'replica'");
      await c.query(`update radcore.purchase_bills set status = 'cancelled', number = 'T-PB-1', place_of_supply = '29', taxable = 0, cgst = 0, sgst = 0,
        igst = 0, round_off = 0, total = 0, posted_entry_id = gen_random_uuid(), cancel_entry_id = gen_random_uuid() where id = $1`, [cancelled]);
      await c.query('commit');
    } finally {
      c.release();
    }
    await add('B-2', '2026-02-01', spares);
    const { id: earlier } = await add('B-3', '2025-02-01');
    const file = await upload([HEADER, row('B-1'), row('B-2'), row('B-3'), 'Debtors total,,,,,,,,,0', 'Creditors total,,,,,,,,,354'].join('\n'));
    expect((await run(importer, file, false)).problems).toEqual([taken(2)]);
    await as(clerk(), (ctx) => dropBill(ctx, { id: entered }));
    expect(await run(importer, file, false)).toMatchObject({ status: 'checked', problems: [] });

    // Two at once: the commit has passed its check and waits for the journal's turn when the bill is entered.
    let held = () => {};
    let release = () => {};
    const holding = new Promise<void>((r) => { held = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const holder = as(system, async (ctx) => { await holdSeries(ctx, [JOURNAL_SERIES]); held(); await gate; });
    await holding;
    const { id: runId } = await start(importer, file, true);
    const importing = handle(importer, runId).then(() => 'done', (e: unknown) => String(e));
    await vi.waitFor(async () => expect((await su().query<{ n: number }>(`select count(*)::int n from pg_locks where not granted
      and database = (select oid from pg_database where datname = current_database())`)).rows[0]?.n).toBe(1), { timeout: 10_000 });
    const { id: meanwhile } = await add('B-1');
    release();
    await holder;
    expect(await importing).toContain('took an opening bill');
    await handle(importer, runId);
    expect(await result(importer, runId)).toMatchObject({ status: 'refused', problems: [taken(2)] });
    await as(clerk(), (ctx) => dropBill(ctx, { id: meanwhile }));
    expect(await run(importer, file, true)).toMatchObject({ status: 'committed', problems: [] });

    // The other way round: a save, a change, and the posting of a draft already there.
    expect(await code(add('b-1'))).toBe('duplicate_bill');
    expect(await code(as(clerk(), (ctx) => changeBill(ctx, { id: earlier, ...draft('B-3') })))).toBe('duplicate_bill');
    expect(await code(add('B-1', '2026-02-01', spares))).toBe('ok');
    expect(await code(add('B-1', '2025-02-01'))).toBe('ok');
    await q("update radcore.purchase_bills b set supplier_invoice_date = '2026-02-01' from p where b.id = $1", [earlier]);
    expect(await code(as(clerk(), (ctx) => postBillNow(ctx, { id: earlier })))).toBe('duplicate_bill');
  });
});
