// RAD-164 PR 2 (M5-07; ADR-010 §4, §8; F31) on PostgreSQL 16: marking 3B filed settles it in the same save, from its
// 6.1: an October freight bill under reverse charge (RCM CGST and SGST 250.00) can't be filed until the GST Cash Ledger
// holds 500.00 (cash_ledger_short); then F31's settlement posts, dated the filing day; undoing the filing reverses it,
// and its cash is free again; and section 16(4)'s time-barred credit refuses a 3B until 4(B)(2) reverses it. In a database
// of its own: it marks returns filed, which every other file's postings meet.
import { randomBytes, randomUUID } from 'node:crypto';
import {
  addAdjustment, addExpense, addExpenseCategory, addParty, askToUndoFiling, cancelGstPaymentNow, gstAdjustmentsOf, gstBooksProblems, postEntry, removeAdjustment,
  reverseEntry, filingUndoSpec, journalEntryById, journalPage, markFiling, openFinancialYear, payGst, postExpenseNow,
} from '@radcore/lib-accounts';
import { addGstAdjustment, askFilingUndo, cancelGstPayment, listGstAdjustments, createExpense, markGstFiling, recordGstPayment } from '@radcore/lib-accounts/contract';
import { gstinCheckChar, percentString, type Money } from '@radcore/lib-common';
import { gstr3bOf, putGstRate, putRcmRule } from '@radcore/lib-gst';
import { getGstr3b } from '@radcore/lib-gst/contract';
import { AppError, decideApproval, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code
  : (e as { cause?: { constraint?: string } }).cause?.constraint ?? String(e)));
const SAC = '99679100';
const m = (x: string) => x as Money;
const cpin = () => String(randomBytes(8).readBigUInt64BE() % 10n ** 14n).padStart(14, '0');

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the GST settlement tests must run, not skip');
});

describe.skipIf(!adminUrl)('settling a filed 3B', { timeout: 60_000 }, () => {
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; freight?: { account: string; categoryId: string } } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  const clerk: Principal = { kind: 'user', userId: randomUUID(), permissions: ['gst:file', 'gst:returns', 'gst:write', 'journal:read', 'payments:write',
    'expenses:write', 'expenses:read', 'accounts:write', 'parties:write', 'books:unlock'] };
  const approver: Principal = { kind: 'user', userId: randomUUID(), permissions: ['books:unlock'] };
  const as = (p: Principal) => <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), WRITE, p, randomUUID(), fn);
  const run = as(clerk);
  const owner = async (text: string, values: unknown[] = []) => su().query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const bank = async () => (await su().query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
  const mark = () => run((ctx) => markFiling(ctx, markGstFiling.input.parse({ return: 'gstr3b', month: '2025-10', arn: 'AA2510250000001', filedOn: '2025-11-15' })));
  const settlementOf = async (filing: string) => run(async (ctx) => {
    const page = await journalPage(ctx, { limit: 100, filter: { from: '2025-11-01', to: '2099-12-31', kind: 'gst_settlement' } });
    return Promise.all(page.items.filter((e) => e.source.id === filing && e.reversesEntryId === null).map(async (e) =>
      (await journalEntryById(ctx, { id: e.id })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).sort()));
  });

  beforeAll(async () => {
    // The run's day, fixed (RC-156): 20 November 2025, after October's filing day, where an undo dates its reversal. Dates only.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2025-11-20T06:00:00Z') });
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 4 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 2 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    await owner(`insert into radcore.company (legal_name, gstin, address_line1, city, pincode)
      select 'Radboards Pvt Ltd', '27AAPFU0939F1ZV', 'Plot 4, Bhosari MIDC', 'Pune', '411019' from p`);
    await owner(`insert into radcore.settings (key, value) select 'gst.filing_start', '"2025-10"' from p`);
    // People, made before any request: an approver's account must be older than what it decides.
    for (const [who, role] of [[clerk, 'accounts'], [approver, 'owner']] as const) {
      await owner('insert into radcore.users (id, email, display_name, role) select $1, $2, $3, $3 from p',
        [who.kind === 'user' ? who.userId : '', `${randomUUID()}@example.test`, role]);
    }
    await run((ctx) => openFinancialYear(ctx, '2025-10-01'));
    // F31: an unregistered transporter in our state bills 10,000.00 of freight in October; GST 5% is ours to pay.
    const account = (await owner("insert into radcore.accounts (name, type) select 'Freight', 'expense' from p returning id")).rows[0]?.id as string;
    const file = (await owner(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'expense_bill', $1, 'bill.pdf', 'application/pdf', 2048, 'ready' from p returning id`, [`expense_bill/${randomUUID()}`])).rows[0]?.id as string;
    await run(async (ctx) => {
      await putGstRate(ctx, { hsn: SAC, effectiveFrom: '2025-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      await putRcmRule(ctx, { prefix: SAC, supplier: 'any', effectiveFrom: '2025-04-01', source: 'Test', note: null, confirmed: false, withdrawnFrom: null,
        reason: 'Test' });
      const { id: supplierId } = await addParty(ctx, { name: 'Transporter', kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27',
        phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addExpenseCategory(ctx, { name: 'Freight', credit: 'allowed', blockedClause: null, accountIds: [account] });
      const { id } = await addExpense(ctx, createExpense.input.parse({ businessDate: '2025-10-10', supplierId, supplierInvoiceNumber: 'GTA/1',
        supplierInvoiceDate: '2025-10-08', supplierGstin: null, payFromAccountId: null, statedTotal: '10000', fileId: file, notes: null,
        lines: [{ categoryId, accountId: account, description: null, taxable: '10000', gstRate: '5', cgst: '0', sgst: '0', igst: '0', sac: SAC }] }));
      await postExpenseNow(ctx, { id });
      own.freight = { account, categoryId };
    });
    // auditor-2 on #522: an October sale (Output CGST and SGST 90.00 each) cancelled on 3 November, before October is
    // filed, is in no 3B, while its entry stays in October and its mirror in November.
    const sold = await run(async (ctx) => postEntry(ctx, { kind: 'invoice', businessDate: '2025-10-20', source: { table: 'invoices', id: randomUUID() },
      lines: [{ account: { system: 'cash' }, debit: m('1180') }, { account: { system: 'sales' }, credit: m('1000') },
        { account: { system: 'output_cgst' }, credit: m('90') }, { account: { system: 'output_sgst' }, credit: m('90') }] }));
    await run((ctx) => reverseEntry(ctx, { entryId: sold.id, businessDate: '2025-11-03', reason: 'Raised in error' }));
  }, 120_000);
  afterAll(async () => {
    vi.useRealTimers();
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('refuses the filing until the cash ledger holds the RCM tax, posts F31’s settlement, and undoing it reverses it', async () => {
    expect(await code(mark())).toBe('cash_ledger_short');
    const c = cpin();
    const accountId = await bank();
    const { id: paid } = await run((ctx) => payGst(ctx, recordGstPayment.input.parse({ businessDate: '2025-11-14', cpin: c, cin: `${c}SBIN`, accountId, igst: '0', cgst: '250',
      sgst: '250', cess: '0' })));
    const { id } = await mark();
    expect(await settlementOf(id)).toEqual([['GST Cash Ledger 0.00 500.00', 'Input CGST 250.00 0.00', 'Input SGST 250.00 0.00', 'RCM CGST Payable 250.00 0.00',
      'RCM Credit Pending 0.00 500.00', 'RCM SGST Payable 250.00 0.00']]);
    const kept = (await su().query<{ cash: unknown }>("select snapshot->'settlement'->'cash' cash from radcore.gst_filings where id = $1", [id])).rows[0]?.cash;
    expect(kept).toEqual({ igst: '0.00', cgst: '250.00', sgst: '250.00', cess: '0.00' });
    // Undone (someone else holding books:unlock approves): the settlement is reversed in the same save, so its cash is free.
    const asked = await run((ctx) => askToUndoFiling(ctx, askFilingUndo.input.parse({ id, reason: 'The wrong ARN was entered' })));
    expect(await code(as(approver)((ctx) => decideApproval(ctx, filingUndoSpec, asked.id, { decision: 'approve', versionHash: asked.versionHash }))))
      .toBe('ok');
    const reversed = (await su().query<{ n: number }>(`select count(*)::int n from radcore.journal_entries
      where kind = 'gst_settlement' and reverses_entry_id is not null`)).rows[0]?.n;
    expect(reversed).toBe(1);
    // Marked again, a new settlement posts from the same cash.
    const { id: filing } = await mark();
    // RAD-155 PR 3 (ADR-010 §7): October's credit nothing used (its RCM credit, 250.00 each) is November's to start from.
    const november = getGstr3b.output.parse(await run((ctx) => gstr3bOf(ctx, { month: '2025-11' })));
    expect([november.t61.creditAvailable, november.t61.carried]).toEqual([{ igst: '0.00', cgst: '250.00', sgst: '250.00', cess: '0.00' },
      { igst: '0.00', cgst: '250.00', sgst: '250.00', cess: '0.00' }]);
    // RAD-155 PR 3b (ADR-010 §6): November's 4(B)(2) and 4(D)(1), entered with a reason; October's 3B is filed, so none there.
    const adjust = (month: string, kind: 'reversal' | 'reclaim', cgst: string) => run((ctx) => addAdjustment(ctx, addGstAdjustment.input.parse({ month,
      kind, igst: '0', cgst, sgst: '0', cess: '0', reason: 'Rule 37: unpaid for 180 days' })));
    expect(await code(adjust('2025-10', 'reversal', '10'))).toBe('already_filed');
    // A reclaim claims back only what a filed month reversed (auditor-2 on #518): none yet, so none; then October's 40.00
    // (as if entered before it was filed) lets 15.00 back, and not 30.00 more.
    expect(await code(adjust('2025-11', 'reclaim', '15'))).toBe('reclaim_exceeds_reversed');
    await su().query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.gst_adjustments (month, kind, igst, cgst, sgst, cess, reason) select '2025-10-01', 'reversal', 0, 40, 0, 0, 'Rule 37' from p`);
    const { id: reversal } = await adjust('2025-11', 'reversal', '40');
    await adjust('2025-11', 'reclaim', '15');
    expect(await code(adjust('2025-11', 'reclaim', '30'))).toBe('reclaim_exceeds_reversed');
    const adjusted = getGstr3b.output.parse(await run((ctx) => gstr3bOf(ctx, { month: '2025-11' })));
    // 4(C) plus 4(D)(1) is 15.00 less 40.00, below 0: its 25.00 is CGST payable, and the credit is the 250.00 brought
    // forward (the architect on RAD-155).
    expect([adjusted.t4.b2.cgst, adjusted.t4.d1.cgst, adjusted.t61.liability.cgst, adjusted.t61.creditAvailable.cgst])
      .toEqual(['40.00', '15.00', '25.00', '250.00']);
    expect(await code(run((ctx) => removeAdjustment(ctx, { id: reversal })))).toBe('ok');
    expect(listGstAdjustments.output.parse(await run((ctx) => gstAdjustmentsOf(ctx, { month: '2025-11' }))).items.map((a) => [a.kind, a.cgst]))
      .toEqual([['reclaim', '15.00']]);

    // RAD-164 PR 3 (ADR-010 §13): the payment the settlement used can't be cancelled (the ledger would go below 0); one
    // it didn't use is mirrored, Dr Bank, Cr GST Cash Ledger, and only once.
    const cancel = (id: string) => code(run((ctx) => cancelGstPaymentNow(ctx, cancelGstPayment.input.parse({ id, businessDate: '2025-11-19',
      reason: 'Entered twice' }))));
    expect(await cancel(paid)).toBe('cash_ledger_short');
    const d = cpin();
    const { id: spare } = await run((ctx) => payGst(ctx, recordGstPayment.input.parse({ businessDate: '2025-11-18', cpin: d, cin: `${d}SBIN`, accountId,
      igst: '0', cgst: '100', sgst: '0', cess: '0' })));
    expect(await cancel(spare)).toBe('ok');
    expect(await cancel(spare)).toBe('not_posted');
    // auditor-2 on #512: a cancelled payment's CPIN is recorded again, rightly this time; a live one's still isn't.
    const again = () => code(run((ctx) => payGst(ctx, recordGstPayment.input.parse({ businessDate: '2025-11-18', cpin: d, cin: `${d}SBIN`, accountId,
      igst: '0', cgst: '120', sgst: '0', cess: '0' }))));
    expect([await again(), await again()]).toEqual(['ok', 'ux_gst_payments_cpin']);
    const mirrored = await run(async (ctx) => {
      const page = await journalPage(ctx, { limit: 100, filter: { from: '2025-11-19', to: '2025-11-19', kind: 'gst_payment' } });
      const e = page.items.find((x) => x.reversesEntryId !== null);
      return (await journalEntryById(ctx, { id: e?.id ?? '' })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).sort();
    });
    expect(mirrored).toEqual(['Bank 100.00 0.00', 'GST Cash Ledger 0.00 100.00']);

    // RAD-164 PR 4 (ADR-010 §8): the books check ties October's filed 3B to the ledger box by box, and the cash ledger to
    // payments less settlements: nothing differs. A return whose figure the books don't show is named, with its month.
    expect(await run((ctx) => gstBooksProblems(ctx))).toEqual([]);
    await su().query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.gst_filings set snapshot = jsonb_set(snapshot, '{gstr3b,t31,d,cgst}', '"260.00"') where id = $1 and exists (select from p)`, [filing]);
    expect((await run((ctx) => gstBooksProblems(ctx))).map((p) => p.message)).toEqual(['3B for 2025-10, 3.1(d) CGST: the return says 260.00, the books 250.00']);

    // auditor-2 on #528 (ADR-010 §10, section 16(4)): October's 3B, undone and filed again on 5 December, is refused
    // while it claims credit on a March 2025 invoice (FY 2024-25, whose limit is 30 November 2025) booked in October (an
    // expense booked after October claims none at posting), until 4(B)(2) reverses it: 90.00 CGST and SGST, less the
    // 40.00 CGST October already reverses.
    vi.setSystemTime(new Date('2025-12-06T06:00:00Z'));
    const undo = await run((ctx) => askToUndoFiling(ctx, askFilingUndo.input.parse({ id: filing, reason: 'Filed again, later' })));
    await as(approver)((ctx) => decideApproval(ctx, filingUndoSpec, undo.id, { decision: 'approve', versionHash: undo.versionHash }));
    const { account, categoryId } = made(own.freight);
    const first14 = '27AABCS1234A1Z';
    const bill = (await owner(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'expense_bill', $1, 'bill.pdf', 'application/pdf', 2048, 'ready' from p returning id`, [`expense_bill/${randomUUID()}`])).rows[0]?.id as string;
    await run(async (ctx) => {
      const supplierGstin = `${first14}${gstinCheckChar(first14)}`;
      const { id: supplierId } = await addParty(ctx, { name: 'Repairer', kinds: ['supplier'], gstin: supplierGstin, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id } = await addExpense(ctx, createExpense.input.parse({ businessDate: '2025-10-25', supplierId, supplierInvoiceNumber: 'R/77',
        supplierInvoiceDate: '2025-03-20', supplierGstin, payFromAccountId: null, statedTotal: '1180', fileId: bill, notes: null,
        lines: [{ categoryId, accountId: account, description: null, taxable: '1000', gstRate: '18', cgst: '90', sgst: '90', igst: '0' }] }));
      await postExpenseNow(ctx, { id });
    });
    const late = () => code(run((ctx) => markFiling(ctx, markGstFiling.input.parse({ return: 'gstr3b', month: '2025-10', arn: 'AA2510250000002',
      filedOn: '2025-12-05' }))));
    expect(await late()).toBe('credit_time_barred');
    await run((ctx) => addAdjustment(ctx, addGstAdjustment.input.parse({ month: '2025-10', kind: 'reversal', igst: '0', cgst: '50', sgst: '90', cess: '0',
      reason: 'Section 16(4): last year’s invoice' })));
    expect(await late()).toBe('ok');
  });
});
