// RAD-152 (M5-02; ADR-009 §2, §3, §10; ADR-006 F27, F28; ADR-007 §8) on a real PostgreSQL, as the runtime login: expenses.
// Each test makes its own suppliers, expense accounts and categories. The company is in Maharashtra (27), as
// tools/test-database.ts makes it. F27: a blocked category claims nothing; F28: an out-of-state hotel's CGST and SGST
// claim nothing, while its IGST variant does; the database holds a line to its category's accounts; cash past the
// day's limit waits for an owner's override.
import { randomBytes, randomUUID } from 'node:crypto';
import {
  addExpense, addExpenseCategory, addParty, cancelExpenseNow, changeExpense, changeExpenseCategory, expenseCashSpec, getExpenseById, journalEntryById, listExpensesPage,
  journalPage, openFinancialYear, postExpenseNow, recordPayment,
} from '@radcore/lib-accounts';
import { createExpense, getExpense, listExpenses, recordPaymentContract } from '@radcore/lib-accounts/contract';
import { dec, gstinCheckChar, percentString } from '@radcore/lib-common';
import { gstr3bOf, putGstRate, putRcmRule, timeBarredCredit, unpaidCreditOf } from '@radcore/lib-gst';
import { getGstr3b, listUnpaidCredit } from '@radcore/lib-gst/contract';
import { AppError, decideApproval, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-16';
const KEYS = ['expenses:read', 'expenses:write', 'accounts:write', 'journal:read', 'parties:write', 'payments:write'];
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const gstin = (state: string) => {
  const first14 = `${state}${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return `${first14}${gstinCheckChar(first14)}`;
};

it('refuses unequal CGST and SGST, and IGST beside them, in the contract, not as a 500 from the CHECK (the auditor on #435)', () => {
  const line = (heads: Record<string, string>) => ({ categoryId: randomUUID(), accountId: randomUUID(), description: null, taxable: '1000', gstRate: '18',
    cgst: '0', sgst: '0', igst: '0', ...heads });
  const input = (l: object) => ({ businessDate: DATE, supplierId: null, supplierInvoiceNumber: 'A', supplierInvoiceDate: DATE, supplierGstin: null,
    payFromAccountId: randomUUID(), statedTotal: '1180', fileId: null, notes: null, lines: [l] });
  expect(createExpense.input.safeParse(input(line({ cgst: '90', sgst: '90' }))).success).toBe(true);
  expect(createExpense.input.safeParse(input(line({ cgst: '90', sgst: '91' }))).success).toBe(false);
  expect(createExpense.input.safeParse(input(line({ cgst: '90', sgst: '90', igst: '180' }))).success).toBe(false);
});

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the expense tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('expenses', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code
    : (e as { cause?: { constraint?: string } }).cause?.constraint ?? (e as { constraint?: string }).constraint ?? String(e)));
  const owner = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  };
  // A person made now, as the approval engine reads their account's age (RAD-38).
  const person = async (permissions = [...KEYS, 'payments:approve']): Promise<Principal> => {
    const role = `t_${letters(10).toLowerCase()}`;
    await owner("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [role]);
    const [u] = await owner<{ id: string }>("insert into radcore.users (email, display_name, role) values ($1, 'Test person', $2) returning id",
      [`expenses-${randomUUID()}@example.test`, role]);
    return { kind: 'user', userId: u?.id ?? '', permissions, ownScope: [], role };
  };
  const file = async () => (await owner<{ id: string }>(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
    values ('expense_bill', $1, 'bill.pdf', 'application/pdf', 2048, 'ready') returning id`, [`expense_bill/${randomUUID()}`]))[0]?.id ?? '';
  const account = async (name: string) => (await owner<{ id: string }>("insert into radcore.accounts (name, type) values ($1, 'expense') returning id",
    [`${name} ${letters(6)}`]))[0]?.id ?? '';
  const systemAccount = async (key: string) => (await su.query<{ id: string }>('select id from radcore.accounts where system_key = $1', [key])).rows[0]?.id ?? '';

  type Setup = { staff: Principal; supplier: string; supplierGstin: string; accountId: string; categoryId: string };
  /** A supplier of `state` (registered unless said), an expense account named `name` and a category on it. */
  async function setup(o: { state: string; name: string; blocked?: string }): Promise<Setup> {
    const staff = await person();
    const supplierGstin = gstin(o.state);
    const accountId = await account(o.name);
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: supplier } = await addParty(ctx, { name: `Supplier ${letters(6)}`, kinds: ['supplier'], gstin: supplierGstin, pan: null,
        composition: false, stateCode: o.state, phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addExpenseCategory(ctx, { name: `${o.name} ${letters(6)}`, credit: o.blocked === undefined ? 'allowed' : 'blocked',
        blockedClause: o.blocked ?? null, accountIds: [accountId] });
      return { supplier, categoryId };
    }, staff);
    return { staff, supplierGstin, accountId, ...made };
  }
  type Line = { taxable: string; gstRate: string; cgst?: string; sgst?: string; igst?: string; sac?: string | null };
  const draft = async (at: Setup, o: { lines: Line[]; total: string; pay: string | null; file?: boolean; supplier?: boolean; invoiceDate?: string;
    day?: string }) => {
    const fileId = o.file === false ? null : await file();
    const input = createExpense.input.parse({ businessDate: o.day ?? DATE, supplierId: o.supplier === false ? null : at.supplier,
      supplierInvoiceNumber: `INV/${letters(5)}`, supplierInvoiceDate: o.invoiceDate ?? DATE, supplierGstin: o.supplier === false ? null : at.supplierGstin,
      payFromAccountId: o.pay, statedTotal: o.total, fileId, notes: null,
      lines: o.lines.map((l) => ({ categoryId: at.categoryId, accountId: at.accountId, description: null, taxable: l.taxable, gstRate: l.gstRate,
        cgst: l.cgst ?? '0', sgst: l.sgst ?? '0', igst: l.igst ?? '0', ...(l.sac === undefined ? {} : { sac: l.sac }) })) });
    return (await run((ctx) => addExpense(ctx, input), at.staff)).id;
  };
  const post = (at: Setup, id: string) => run((ctx) => postExpenseNow(ctx, { id }), at.staff);
  const entryOf = (at: Setup, id: string, reversal = false) => run(async (ctx) => {
    const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: '2026-12-31', kind: 'expense' } });
    const e = page.items.find((x) => x.source.id === id && (x.reversesEntryId !== null) === reversal);
    return (await journalEntryById(ctx, { id: e?.id ?? '' })).lines.map((l) => `${l.account.name.replace(/ [A-Z]{6}$/, '')} ${l.debit} ${l.credit}`).sort();
  }, at.staff);
  const credit = async (id: string) => (await run((ctx) => getExpenseById(ctx, { id }), (await person()))).lines.map((l) => l.credit);

  // F27: staff lunch, 1,000.00 plus 5% from a Maharashtra restaurant, paid in cash; "Staff welfare" is blocked under 17(5)(b).
  it('posts F27: a blocked category claims nothing, Dr Staff Welfare 1,050.00, Cr Cash 1,050.00, numbered EX', async () => {
    const at = await setup({ state: '27', name: 'Staff Welfare', blocked: '(b)(i)' });
    const id = await draft(at, { lines: [{ taxable: '1000', gstRate: '5', cgst: '25', sgst: '25' }], total: '1050', pay: await systemAccount('cash') });
    const posted = await post(at, id);
    expect([posted.status, posted.number]).toEqual(['posted', expect.stringMatching(/^EX\//) as unknown]);
    expect(await entryOf(at, id)).toEqual(['Cash 0.00 1050.00', 'Staff Welfare 1050.00 0.00'].sort());
    expect(await credit(id)).toEqual([{ cgst: '0.00', sgst: '0.00', igst: '0.00', reason: 'blocked' }]);
  });

  // F28: a Karnataka hotel, 2,000.00 plus CGST and SGST 120.00 each, by bank; and its variant, a Karnataka cloud supplier's IGST.
  it('posts F28: an out-of-state hotel’s CGST and SGST claim nothing (state); its IGST variant claims 360.00', async () => {
    const hotel = await setup({ state: '29', name: 'Travel' });
    const bank = await systemAccount('bank');
    const stay = await draft(hotel, { lines: [{ taxable: '2000', gstRate: '12', cgst: '120', sgst: '120' }], total: '2240', pay: bank });
    await post(hotel, stay);
    expect(await entryOf(hotel, stay)).toEqual(['Bank 0.00 2240.00', 'Travel 2240.00 0.00'].sort());
    expect(await credit(stay)).toEqual([{ cgst: '0.00', sgst: '0.00', igst: '0.00', reason: 'state' }]);
    const cloud = await setup({ state: '29', name: 'Software' });
    const bill = await draft(cloud, { lines: [{ taxable: '2000', gstRate: '18', igst: '360' }], total: '2360', pay: bank });
    await post(cloud, bill);
    expect(await entryOf(cloud, bill)).toEqual(['Bank 0.00 2360.00', 'Input IGST 360.00 0.00', 'Software 2000.00 0.00'].sort());
    expect(await credit(bill)).toEqual([{ cgst: '0.00', sgst: '0.00', igst: '360.00', reason: null }]);
  });

  // RAD-155 PR 3c (ADR-010 §10): an October 2024 expense claiming credit on a March 2024 invoice (FY 2023-24, whose
  // 16(4) limit is 30 November 2024) is time-barred credit for a 3B filed on 5 December, not for one filed on 20 November;
  // and, on credit and unpaid, it's on the 180-day list 180 days from its invoice date (Rule 37: 11 September 2024), not before.
  it('counts prior-year credit for a 3B filed after 30 November, and lists a bill unpaid for 180 days', async () => {
    const at = await setup({ state: '27', name: 'Repairs' });
    await run((ctx) => openFinancialYear(ctx, '2024-10-12'), at.staff);
    const id = await draft(at, { lines: [{ taxable: '1000', gstRate: '18', cgst: '90', sgst: '90' }], total: '1180', pay: null, invoiceDate: '2024-03-15',
      day: '2024-10-12' });
    await post(at, id);
    const reader = await person([...KEYS, 'gst:returns']);
    const barred = (filedOn: string) => run((ctx) => timeBarredCredit(ctx, '2024-10', filedOn), reader);
    expect([await barred('2024-12-05'), await barred('2024-11-20')]).toEqual([{ igst: '0.00', cgst: '90.00', sgst: '90.00', cess: '0.00' },
      { igst: '0.00', cgst: '0.00', sgst: '0.00', cess: '0.00' }]);
    const listed = async (asAt: string) => listUnpaidCredit.output.parse(await run((ctx) => unpaidCreditOf(ctx, { asAt }), reader))
      .items.filter((i) => i.documentId === id).map((i) => [i.invoiceDate, i.unpaid, i.credit, i.days]);
    expect([await listed('2024-10-12'), await listed('2024-09-11'), await listed('2024-09-10')]).toEqual([[['2024-03-15', '1180.00', '180.00', 211]],
      [['2024-03-15', '1180.00', '180.00', 180]], []]);
  });

  // ADR-010 §10 (CA-12, section 16(4)): an invoice of FY 2025-26 booked on 16 November 2026, after 31 October, would be
  // claimed in a 3B filed after 30 November, so it claims nothing and its tax is the expense's cost.
  it('claims nothing on a prior-year invoice booked after 31 October (time_barred), the tax in the account', async () => {
    const at = await setup({ state: '27', name: 'Repairs' });
    const id = await draft(at, { lines: [{ taxable: '1000', gstRate: '18', cgst: '90', sgst: '90' }], total: '1180', pay: await systemAccount('cash'),
      invoiceDate: '2026-03-20' });
    await post(at, id);
    expect(await credit(id)).toEqual([{ cgst: '0.00', sgst: '0.00', igst: '0.00', reason: 'time_barred' }]);
    expect(await entryOf(at, id)).toEqual(['Cash 0.00 1180.00', 'Repairs 1180.00 0.00'].sort());
  });

  it('posts one on credit to its supplier, and cancelling it mirrors the entry, so the supplier is owed nothing', async () => {
    const at = await setup({ state: '27', name: 'Repairs' });
    const id = await draft(at, { lines: [{ taxable: '10000', gstRate: '18', cgst: '900', sgst: '900' }], total: '11800', pay: null });
    await post(at, id);
    expect(await entryOf(at, id)).toEqual(['Creditors 0.00 11800.00', 'Input CGST 900.00 0.00', 'Input SGST 900.00 0.00', 'Repairs 10000.00 0.00'].sort());
    await run((ctx) => cancelExpenseNow(ctx, { id, businessDate: DATE, reason: 'Entered twice' }), at.staff);
    expect(await entryOf(at, id, true)).toEqual(['Creditors 11800.00 0.00', 'Input CGST 0.00 900.00', 'Input SGST 0.00 900.00', 'Repairs 0.00 10000.00'].sort());
    const [owed] = (await su.query<{ v: string }>(`select coalesce(sum(l.credit - l.debit), 0)::numeric(18, 2)::text as v from radcore.journal_lines l
      join radcore.accounts a on a.id = l.account_id where a.system_key = 'creditors' and l.party_id = $1`, [at.supplier])).rows;
    expect(owed?.v).toBe('0.00');
    expect((await run((ctx) => getExpenseById(ctx, { id }), at.staff)).status).toBe('cancelled');
    // Both reads name the supplier, through their contracts' own outputs (ui's expense screens, Refs RAD-152).
    const [{ name = '' } = {}] = (await su.query<{ name: string }>('select name from radcore.parties where id = $1', [at.supplier])).rows;
    expect(getExpense.output.parse(await run((ctx) => getExpenseById(ctx, { id }), at.staff)).supplierName).toBe(name);
    let listed: string | null | undefined;
    for (let after: string | undefined, more = true; more && listed === undefined;) {
      const page = listExpenses.output.parse(await run((ctx) => listExpensesPage(ctx, listExpenses.input.parse({ filter: { status: 'cancelled' }, limit: 100,
        ...(after === undefined ? {} : { after }) })), at.staff));
      listed = page.items.find((e) => e.id === id)?.supplierName;
      [after, more] = [page.next ?? undefined, page.next !== null];
    }
    expect(listed).toBe(name);
  });

  // RAD-259: the list's search box finds the payee's name or the number within what the reader may see; never a GSTIN.
  it('searches the list by the payee’s name, within the reader’s own scope, and never by GSTIN', async () => {
    const at = await setup({ state: '27', name: 'Searched' });
    const id = await draft(at, { lines: [{ taxable: '500', gstRate: '0' }], total: '500', pay: null });
    const [{ name = '' } = {}] = (await su.query<{ name: string }>('select name from radcore.parties where id = $1', [at.supplier])).rows;
    const search = async (text: string, as: Principal) => (await run((ctx) => listExpensesPage(ctx,
      listExpenses.input.parse({ filter: { search: text }, limit: 10 })), as)).items.map((e) => e.id);
    expect(await search(name, at.staff)).toEqual([id]);
    expect(await search(at.supplierGstin, at.staff)).toEqual([]);
    const other = await person();
    expect(await search(name, { ...other, ownScope: ['expenses:read'] } as Principal)).toEqual([]);
  });

  it('refuses posting with no bill, tax that doesn’t match its rate, a total that doesn’t match, and on credit with no supplier', async () => {
    const at = await setup({ state: '27', name: 'Printing' });
    const bank = await systemAccount('bank');
    expect(await code(post(at, await draft(at, { lines: [{ taxable: '1000', gstRate: '18', cgst: '90', sgst: '90' }], total: '1180', pay: bank,
      file: false })))).toBe('bill_file_required');
    expect(await code(post(at, await draft(at, { lines: [{ taxable: '1000', gstRate: '18', cgst: '60', sgst: '60' }], total: '1120', pay: bank }))))
      .toBe('tax_mismatch');
    expect(await code(post(at, await draft(at, { lines: [{ taxable: '1000', gstRate: '18', cgst: '90', sgst: '90' }], total: '1200', pay: bank }))))
      .toBe('total_mismatch');
    expect(await code(draft(at, { lines: [{ taxable: '1000', gstRate: '0' }], total: '1000', pay: null, supplier: false }))).toBe('needs_supplier');
  });

  it('refuses a GSTIN that isn’t the supplier’s, and an account outside the line’s category, in the service and the database', async () => {
    const at = await setup({ state: '27', name: 'Courier' });
    const other = await account('Courier other');
    const id = await draft(at, { lines: [{ taxable: '500', gstRate: '0' }], total: '500', pay: await systemAccount('bank') });
    const input = { id, businessDate: DATE, supplierId: at.supplier, supplierInvoiceNumber: 'INV/1', supplierInvoiceDate: DATE, supplierGstin: gstin('27'),
      payFromAccountId: await systemAccount('bank'), statedTotal: '500.00' as never, fileId: null, notes: null,
      lines: [{ categoryId: at.categoryId, accountId: at.accountId, description: null, taxable: '500.00' as never, gstRate: '0' as never,
        cgst: '0.00' as never, sgst: '0.00' as never, igst: '0.00' as never }] };
    expect(await code(run((ctx) => changeExpense(ctx, input), at.staff))).toBe('gstin_mismatch');
    const line = { ...input.lines[0], accountId: other };
    expect(await code(run((ctx) => changeExpense(ctx, { ...input, supplierGstin: at.supplierGstin, lines: [line as never] }), at.staff))).toBe('not_in_category');
    expect(await code(owner('update radcore.expense_lines set account_id = $2 where expense_id = $1', [id, other]))).toBe('fk_expense_lines_category_account');
  });

  it('refuses taking an account off a category while an expense line names it (the route answers it as account_in_use)', async () => {
    const at = await setup({ state: '27', name: 'Fuel' });
    const spare = await account('Fuel spare');
    await draft(at, { lines: [{ taxable: '300', gstRate: '0' }], total: '300', pay: await systemAccount('bank') });
    expect(await code(run((ctx) => changeExpenseCategory(ctx, { id: at.categoryId, accountIds: [spare], reason: 'Test' }), at.staff)))
      .toBe('fk_expense_lines_category_account');
  });

  // Section 40A(3) (the architect on #435): a supplier's cash payments and cash expenses are one day's figure. 6,000.00
  // by payment and 5,000.00 by expense pass 10,000.00 together, so whichever is saved second asks for the override.
  for (const first of ['payment', 'expense'] as const) {
    it(`counts cash payments and cash expenses to one supplier as one day’s figure: the ${first} first, the other waits`, async () => {
      const at = await setup({ state: '27', name: 'Loading' });
      const cash = await systemAccount('cash');
      const pay = async () => (await run((ctx) => recordPayment(ctx, recordPaymentContract.input.parse({ kind: 'payment', partyId: at.supplier,
        businessDate: DATE, amount: '6000', accountId: cash })), at.staff)).status;
      const spend = async () => (await post(at, await draft(at, { lines: [{ taxable: '5000', gstRate: '0' }], total: '5000', pay: cash }))).status;
      const [one, two] = first === 'payment' ? [await pay(), await spend()] : [await spend(), await pay()];
      expect([one, two]).toEqual(['posted', 'pending_approval']);
    });
  }

  it('refuses a GSTIN with no supplier (gstin_mismatch)', async () => {
    const at = await setup({ state: '27', name: 'Snacks' });
    const [fileId, cash0] = [await file(), await systemAccount('cash')];
    expect(await code(run((ctx) => addExpense(ctx, createExpense.input.parse({ businessDate: DATE, supplierId: null, supplierInvoiceNumber: 'B1',
      supplierInvoiceDate: DATE, supplierGstin: at.supplierGstin, payFromAccountId: cash0, statedTotal: '100', fileId, notes: null,
      lines: [{ categoryId: at.categoryId, accountId: at.accountId, description: null, taxable: '100', gstRate: '0', cgst: '0', sgst: '0', igst: '0' }] })),
      at.staff))).toBe('gstin_mismatch');
  });

  // ADR-007 §8: cash payments to one party past 10,000.00 in a day need an owner's override, which posts it.
  it('waits for someone else’s override on cash past the day’s limit, then posts', async () => {
    const at = await setup({ state: '27', name: 'Labour' });
    // Made before the request: an approver's account is older than what it decides (RAD-38). It holds payments:approve
    // alone, no expenses key, as an owner may.
    const approver = await person(['payments:approve']);
    const id = await draft(at, { lines: [{ taxable: '12000', gstRate: '0' }], total: '12000', pay: await systemAccount('cash') });
    expect(await post(at, id)).toEqual({ status: 'pending_approval', number: null });
    const [asked] = (await su.query<{ id: string; version_hash: string }>(`select id, version_digest as version_hash from radcore.approvals
      where kind = 'expense-cash' and record_id = $1`, [id])).rows;
    const decide = (as: Principal) => run((ctx) => decideApproval(ctx, expenseCashSpec, asked?.id ?? '', { decision: 'approve',
      versionHash: asked?.version_hash ?? '' }), as);
    expect(await code(decide(at.staff))).toBe('own_request');
    await decide(approver);
    expect((await run((ctx) => getExpenseById(ctx, { id }), at.staff)).status).toBe('posted');
    expect(await entryOf(at, id)).toEqual(['Cash 0.00 12000.00', 'Labour 12000.00 0.00'].sort());
  });

  // RAD-153 PR 2 (ADR-010 §4, F31): an expense line its SAC puts under reverse charge, from a supplier the rule covers on
  // the supplier's date. Its bill shows no tax; we owe it to RCM Payable, its credit waiting in RCM Credit Pending. Each
  // test rates and rules SAC codes of its own, under 99 with 8 digits, that no rule covers yet.
  describe('reverse charge', () => {
    /** A SAC of the test's own, 8 digits under 99, that no rule covers yet: a seeded one ('99821', '99852', …) or another
     * test's would put its line under reverse charge (rcm_bill_has_tax, the flake on #490). */
    const sac = async (): Promise<string> => {
      const s = `99${String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0')}`;
      const covered = (await su.query('select 1 from radcore.rcm_rules where starts_with($1, prefix)', [s])).rowCount ?? 0;
      return covered === 0 ? s : sac();
    };
    const rated = async (at: Setup, rate: string, rule?: { from: string; withdrawnFrom?: string }) => {
      const s = await sac();
      await run(async (ctx) => {
        await putGstRate(ctx, { hsn: s, effectiveFrom: '2026-04-01', rate: percentString().parse(rate), source: 'Test', note: null, reason: 'Test' });
        if (rule !== undefined) {
          await putRcmRule(ctx, { prefix: s, supplier: 'any', effectiveFrom: rule.from, source: 'Test', note: null, confirmed: false,
            withdrawnFrom: rule.withdrawnFrom ?? null, reason: 'Test' });
        }
      }, at.staff);
      return s;
    };
    /** `at`'s category and account, with an unregistered transporter of Maharashtra, or an overseas supplier, of its own. */
    const supplied = async (at: Setup, overseas = false) => {
      const { id } = await run((ctx) => addParty(ctx, { name: `Supplier ${letters(6)}`, kinds: ['supplier'], gstin: null, pan: null, composition: false,
        overseas, stateCode: overseas ? '96' : '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null }), at.staff);
      return { ...at, supplier: id, supplierGstin: null as unknown as string };
    };
    const rcmOf = async (id: string) => (await run((ctx) => getExpenseById(ctx, { id }), await person())).lines.map((l) => [l.sac, l.reverseCharge, l.credit]);

    it('books F31: Dr Freight 10,000.00, Dr RCM Credit Pending 500.00, Cr RCM CGST and SGST Payable 250.00, Cr the supplier 10,000.00', async () => {
      const at = await supplied(await setup({ state: '27', name: 'Freight' }));
      const s = await rated(at, '5', { from: DATE });
      const id = await draft(at, { lines: [{ taxable: '10000', gstRate: '5', sac: s }], total: '10000', pay: null });
      await post(at, id);
      expect(await entryOf(at, id)).toEqual(['Creditors 0.00 10000.00', 'Freight 10000.00 0.00', 'RCM CGST Payable 0.00 250.00',
        'RCM Credit Pending 500.00 0.00', 'RCM SGST Payable 0.00 250.00'].sort());
      expect(await rcmOf(id)).toEqual([[s, { cgst: '250.00', sgst: '250.00', igst: '0.00' }, { cgst: '250.00', sgst: '250.00', igst: '0.00', reason: null }]]);
    });

    it('owes the tax and claims none on a blocked category, and refuses a line that shows the supplier’s GST (rcm_bill_has_tax)', async () => {
      const at = await supplied(await setup({ state: '27', name: 'Freight', blocked: '(b)(i)' }));
      const s = await rated(at, '5', { from: DATE });
      const id = await draft(at, { lines: [{ taxable: '10000', gstRate: '5', sac: s }], total: '10000', pay: null });
      await post(at, id);
      expect(await entryOf(at, id)).toEqual(['Creditors 0.00 10000.00', 'Freight 10500.00 0.00', 'RCM CGST Payable 0.00 250.00',
        'RCM SGST Payable 0.00 250.00'].sort());
      const taxed = await draft(at, { lines: [{ taxable: '10000', gstRate: '5', cgst: '250', sgst: '250', sac: s }], total: '10500', pay: null });
      expect(await code(post(at, taxed))).toBe('rcm_bill_has_tax');
    });

    it('books an overseas supplier’s service as IGST reverse charge, by its category’s default SAC, whatever the rules say', async () => {
      const at = await setup({ state: '27', name: 'Advertising' });
      const s = await rated(at, '18');
      await run((ctx) => changeExpenseCategory(ctx, { id: at.categoryId, defaultSac: s, reason: 'Test' }), at.staff);
      const abroad = await supplied(at, true);
      const id = await draft(abroad, { lines: [{ taxable: '10000', gstRate: '18' }], total: '10000', pay: null });
      await post(abroad, id);
      expect(await entryOf(abroad, id)).toEqual(['Advertising 10000.00 0.00', 'Creditors 0.00 10000.00', 'RCM Credit Pending 1800.00 0.00',
        'RCM IGST Payable 0.00 1800.00'].sort());
      expect((await rcmOf(id))[0]?.[0]).toBe(s);
      // RAD-155 (ADR-010 §15's M5-03): it's in gst_inward_lines as overseas reverse charge, so 3B puts it in 4(A)(2), through the route's contract.
      const [row] = (await su.query<{ overseas: boolean; rcm: string; credit: string }>(`select overseas, rcm_igst::text rcm, credit_igst::text credit
        from radcore.gst_inward_lines where document_id = $1`, [id])).rows;
      expect(row).toEqual({ overseas: true, rcm: '1800.00', credit: '1800.00' });
      const g = getGstr3b.output.parse(await run((ctx) => gstr3bOf(ctx, { month: DATE.slice(0, 7) }), await person([...KEYS, 'gst:returns'])));
      expect([dec(g.t4.a2.igst).gte(1800), dec(g.t31.d.igst).gte(1800)]).toEqual([true, true]);
    });

    it('refuses an overseas supplier’s line with no SAC and no category default, at the line’s SAC (sac_required, auditor-2 on #466)', async () => {
      const abroad = await supplied(await setup({ state: '27', name: 'Advertising' }), true);
      // At 0% the line fits its tax, so without the check it would post owing no RCM at all.
      const id = await draft(abroad, { lines: [{ taxable: '10000', gstRate: '0' }], total: '10000', pay: null });
      const refused = await post(abroad, id).then(() => null, (e: unknown) => e as AppError);
      expect([refused?.code, refused?.issues[0]?.path]).toEqual(['sac_required', ['lines', 0, 'sac']]);
    });

    it('stops reverse charge from a rule’s withdrawal day: the supplier’s own GST is then on its bill', async () => {
      const at = await supplied(await setup({ state: '27', name: 'Freight' }));
      const s = await rated(at, '5', { from: '2026-04-01', withdrawnFrom: DATE });
      const id = await draft(at, { lines: [{ taxable: '10000', gstRate: '5', cgst: '250', sgst: '250', sac: s }], total: '10500', pay: null });
      await post(at, id);
      expect((await rcmOf(id))[0]?.[1]).toBeNull();
    });
  });
});
