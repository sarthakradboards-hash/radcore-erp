// RAD-274 (ADR-009 §13) on PostgreSQL 16: GET /to-pay and GET /to-pay/:id through the real routes. The figures are the
// payables ageing's own. As tools/ageing.test.ts does, a fixture bill table registered as a payable charge stands in
// for lib-purchasing's bills; the expense and its cancel are real, and an opening bill is Vyapar's table. In a database
// of its own, so the side's totals hold only these suppliers; today is faked (Date only), so the run date decides
// nothing (RC-156).
import { randomUUID } from 'node:crypto';
import {
  addExpense, addExpenseCategory, addParty, ageing, allocatePayment, applyCredit, cancelExpenseNow, cancelPayment, openFinancialYear, postEntry,
  postExpenseNow, recordPayment, reverseAllocation,
  reverseCreditApplication, reverseEntry,
} from '@radcore/lib-accounts';
import { createExpense, getToPay, listToPay } from '@radcore/lib-accounts/contract';
import { dec, isMasked, moneyString, requestFor, type Contract } from '@radcore/lib-common';
import { loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import accountRoutes from '../apps/api/src/routes/accounts.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const BILLS = 't_to_pay_bills';
const CREDITS = 't_to_pay_credits';
// 01:30 on 1 December in India, still 30 November in UTC: a date worked out in UTC would be a day early.
const NOW = new Date('2026-11-30T20:00:00Z');
const m = (s: string) => moneyString().parse(s);
const CLERK: Principal = { kind: 'user', userId: randomUUID(), ownScope: [], permissions: ['reports:read', 'cost:read', 'expenses:read',
  'expenses:write', 'accounts:write', 'parties:write', 'payments:write'] };
type Row = { partyId: string; name: string; outstanding: string; overdue: string; dueThisWeek: string; oldestDue: string | null; notOnABill: string; advances: string };
type Party = { outstanding: string; overdue: string; notOnABill: string; advances: string; bills: Bill[]; credits: { left: unknown }[];
  applied: { amount: unknown }[] };
type List = { items: Row[]; next: string | null; totals: Omit<Row, 'partyId' | 'name'> };
type Bill = { table: string; id: string; entryNumber: string; number: string | null; due: string; overdue: boolean; open: unknown };

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the To pay tests must run, not skip');
});

describe.skipIf(!adminUrl)('To pay', { timeout: 120_000 }, () => {
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>;
    ids?: Record<'mixed' | 'week' | 'later' | 'overpaid' | 'cancelled' | 'named' | 'credited', string> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('Made in beforeAll');
    return x;
  };
  const run = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), { readOnly: false, isolation: 'read committed' }, CLERK, randomUUID(), fn);
  async function owner<T extends pg.QueryResultRow>(text: string, values: unknown[] = [], role?: string): Promise<T[]> {
    const c = await made(own.su).connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      if (role !== undefined) await c.query(`set local role ${role}`);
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
  const supplier = async (name: string, creditDays = 0) => (await owner<{ id: string }>(`insert into radcore.parties (name, supplier, state_code, credit_days)
    values ($1, true, '27', $2) returning id`, [`${name} ${randomUUID()}`, creditDays]))[0]?.id ?? '';
  const bill = async (partyId: string, on: string, total: string) => {
    const id = (await owner<{ id: string }>(`insert into radcore.${BILLS} (party_id, status, total, business_date) values ($1, 'posted', $2, $3)
      returning id`, [partyId, total, on]))[0]?.id ?? '';
    await run((ctx) => postEntry(ctx, { kind: 'purchase_bill', businessDate: on, source: { table: BILLS, id },
      lines: [{ account: { system: 'sales' }, debit: m(total) }, { account: { system: 'creditors' }, partyId, credit: m(total) }] }));
    return id;
  };
  const payment = async (partyId: string, amount: string) => {
    const bank = (await owner<{ id: string }>("select id from radcore.accounts where system_key = 'bank'"))[0]?.id ?? '';
    return (await run((ctx) => recordPayment(ctx, { kind: 'payment', partyId, businessDate: '2026-11-30', amount: m(amount), accountId: bank }))).id;
  };
  /** Sends the request to the real route as `who`, early on 1 December in India. */
  const get = async <T>(contract: Contract, input: unknown, who: Principal = CLERK): Promise<{ status: number; body: T }> => {
    const cfg = loadConfig(testSettings(), 'api');
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db: made(own.db), authenticate: async () => who, routes: accountRoutes }),
      0, '127.0.0.1');
    try {
      // A direct request, as the screen's own: any other sees pii() and cost() masked whatever its keys (ADR-005 §7c).
      const res = await fetch(`http://127.0.0.1:${server.port}${requestFor(contract, input).path}`, { headers: { 'sec-fetch-site': 'same-origin' } });
      return { status: res.status, body: (await res.json()) as T };
    } finally {
      await server.stop();
      vi.useRealTimers();
    }
  };

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    await run((ctx) => openFinancialYear(ctx, '2026-04-10'));
    // Posting an expense judges its input credit against the company's own GSTIN and state.
    await owner(`insert into radcore.company (legal_name, gstin, address_line1, city, pincode)
      values ('Radboards Pvt Ltd', '27AAPFU0939F1ZV', 'Plot 4, Bhosari MIDC', 'Pune', '411019')`);
    for (const [table, kind] of [[BILLS, 'charge'], [CREDITS, 'credit']] as const) {
    await owner(`create table radcore.${table} (id uuid primary key default gen_random_uuid(), party_id uuid not null, status text not null,
      total numeric(18,2) not null, business_date date not null,
      created_at timestamptz not null default now(), created_by text not null default 'system:test',
      updated_at timestamptz not null default now(), updated_by text not null default 'system:test')`, [], 'radcore_owner');
    await owner(`select radcore.audit_attach('${table}', keep => array['party_id', 'status', 'total', 'business_date'])`);
    await owner(`grant select, insert, update on radcore.${table} to radcore_app`);
    await owner(`create trigger guard_applied_cancel before update of status on radcore.${table}
      for each row execute function radcore.guard_applied_cancel()`);
    await owner(`insert into radcore.allocatable_documents (document_table, side, kind) values ('${table}', 'payable', '${kind}')`);
    }

    // Due yesterday 100 with 40 paid on it, due today 50, and an advance of 30 on no bill.
    const mixed = await supplier('Mixed');
    const yesterday = await bill(mixed, '2026-11-30', '100.00');
    await bill(mixed, '2026-12-01', '50.00');
    await payment(mixed, '30.00');
    const paid = await payment(mixed, '40.00');
    await run((ctx) => allocatePayment(ctx, { id: paid, businessDate: '2026-11-30',
      lines: [{ documentTable: BILLS, documentId: yesterday, amount: m('40.00') }] }));
    // A supplier's credits, one applied to the bill and one not; a payment applied, taken back and cancelled; and cash
    // past the day's limit, still waiting for approval, so it isn't posted.
    const credited = await supplier('Credited');
    const owing = await bill(credited, '2026-11-30', '100.00');
    const credit = async (total: string) => {
      const id = (await owner<{ id: string }>(`insert into radcore.${CREDITS} (party_id, status, total, business_date)
        values ($1, 'posted', $2, '2026-11-30') returning id`, [credited, total]))[0]?.id ?? '';
      await run((ctx) => postEntry(ctx, { kind: 'purchase_bill', businessDate: '2026-11-30', source: { table: CREDITS, id },
        lines: [{ account: { system: 'creditors' }, partyId: credited, debit: m(total) }, { account: { system: 'sales' }, credit: m(total) }] }));
      return id;
    };
    const applied = await credit('15.00');
    await credit('5.00');
    await run((ctx) => applyCredit(ctx, { creditTable: CREDITS, creditId: applied, documentTable: BILLS, documentId: owing,
      amount: m('15.00'), businessDate: '2026-11-30' }));
    const undone = await payment(credited, '30.00');
    const { ids: [allocation] } = await run((ctx) => allocatePayment(ctx, { id: undone, businessDate: '2026-11-30',
      lines: [{ documentTable: BILLS, documentId: owing, amount: m('30.00') }] }));
    await run((ctx) => reverseAllocation(ctx, { id: allocation ?? '', businessDate: '2026-11-30', reason: 'Applied in error' }));
    await run((ctx) => cancelPayment(ctx, { id: undone, businessDate: '2026-11-30', reason: 'Never left the bank' }));
    // The approval engine reads the asker's account, so this one is a person who exists.
    const role = 't_to_pay_asker';
    await owner("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [role]);
    const userId = (await owner<{ id: string }>("insert into radcore.users (email, display_name, role) values ($1, 'Test person', $2) returning id",
      [`to-pay-${randomUUID()}@example.test`, role]))[0]?.id ?? '';
    const cash = (await owner<{ id: string }>("select id from radcore.accounts where system_key = 'cash'"))[0]?.id ?? '';
    const asker: Principal = { kind: 'user', userId, permissions: ['payments:write'], ownScope: [], role };
    const waiting = await runInTransaction(made(own.db), { readOnly: false, isolation: 'read committed' }, asker, randomUUID(),
      (ctx) => recordPayment(ctx, { kind: 'payment', partyId: credited, businessDate: '2026-11-30', amount: m('20000.00'), accountId: cash }));
    expect(waiting.status).toBe('pending_approval');
    // Due in six days, and in seven.
    const week = await supplier('Week', 6);
    await bill(week, '2026-12-01', '20.00');
    const later = await supplier('Later', 7);
    await bill(later, '2026-12-01', '10.00');
    const overpaid = await supplier('Overpaid');
    await payment(overpaid, '25.00');

    // An expense on credit, another cancelled, and Vyapar's opening bill: the two kinds of supplier's number.
    const address = { pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null };
    const named = (await run((ctx) => addParty(ctx, { name: `Named ${randomUUID()}`, kinds: ['supplier'], gstin: null, ...address }))).id;
    const cancelled = (await run((ctx) => addParty(ctx, { name: `Cancelled ${randomUUID()}`, kinds: ['supplier'], gstin: null, ...address }))).id;
    const accountId = (await owner<{ id: string }>("insert into radcore.accounts (name, type) values ('Made-up upkeep', 'expense') returning id"))[0]?.id ?? '';
    const { id: categoryId } = await run((ctx) => addExpenseCategory(ctx, { name: 'Made-up upkeep', credit: 'blocked', blockedClause: '(b)(i)',
      accountIds: [accountId] }));
    const expense = async (supplierId: string, number: string) => {
      const fileId = (await owner<{ id: string }>(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
        values ('expense_bill', $1, 'bill.pdf', 'application/pdf', 2048, 'ready') returning id`, [`expense_bill/${randomUUID()}`]))[0]?.id ?? '';
      const input = createExpense.input.parse({ businessDate: '2026-11-16', supplierId, supplierInvoiceNumber: number, supplierInvoiceDate: '2026-11-16',
        supplierGstin: null, payFromAccountId: null, statedTotal: '70', fileId, notes: null,
        lines: [{ categoryId, accountId, description: null, taxable: '70', gstRate: '0', cgst: '0', sgst: '0', igst: '0' }] });
      const { id } = await run((ctx) => addExpense(ctx, input));
      await run((ctx) => postExpenseNow(ctx, { id }));
      return id;
    };
    await expense(named, 'MADE-UP-1');
    const dropped = await expense(cancelled, 'MADE-UP-2');
    await run((ctx) => cancelExpenseNow(ctx, { id: dropped, businessDate: '2026-11-16', reason: 'Entered twice' }));
    const opening = (await owner<{ id: string }>(`insert into radcore.opening_bills (party_id, business_date, number, document_date, total, due_date, place_of_supply)
      values ($1, '2026-04-10', 'MADE-UP-VY', '2026-02-15', 5, '2026-03-15', '27') returning id`, [named]))[0]?.id ?? '';
    await run((ctx) => postEntry(ctx, { kind: 'opening', businessDate: '2026-04-10', source: { table: 'opening_bills', id: opening },
      lines: [{ account: { system: 'sales' }, debit: m('5.00') }, { account: { system: 'creditors' }, partyId: named, credit: m('5.00') }] }));
    own.ids = { mixed, week, later, overpaid, cancelled, named, credited };
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('lists what each supplier is owed, and its totals are the ageing’s and the Creditors balance', async () => {
    const { mixed, week, later, overpaid, cancelled, named, credited } = made(own.ids);
    const all = (await get<List>(listToPay, { filter: {}, limit: 200 })).body;
    const row = (id: string) => all.items.find((r) => r.partyId === id);
    expect(row(mixed)).toMatchObject({ outstanding: '110.00', overdue: '60.00', dueThisWeek: '50.00', oldestDue: '2026-11-30', notOnABill: '0.00', advances: '30.00' });
    expect(row(week)).toMatchObject({ overdue: '0.00', dueThisWeek: '20.00', oldestDue: '2026-12-07' });
    expect(row(later)).toMatchObject({ overdue: '0.00', dueThisWeek: '0.00', oldestDue: '2026-12-08' });
    expect(row(overpaid)).toMatchObject({ outstanding: '0.00', oldestDue: null, notOnABill: '0.00', advances: '25.00' });
    expect(row(named)).toMatchObject({ outstanding: '75.00', overdue: '75.00', oldestDue: '2026-03-15' });
    expect(row(cancelled)).toBeUndefined();
    // The bill is down only by the credit applied, so the other is an advance; neither payment changes anything.
    expect(row(credited)).toMatchObject({ outstanding: '85.00', dueThisWeek: '0.00', overdue: '85.00', notOnABill: '0.00', advances: '5.00' });
    // Most overdue first, then most owed; paid ahead of us comes last.
    expect(all.items.map((r) => r.partyId)).toEqual([credited, named, mixed, week, later, overpaid]);

    // The rows add up to the totals.
    for (const column of ['outstanding', 'overdue', 'dueThisWeek', 'notOnABill', 'advances'] as const) {
      expect(all.items.reduce((t, r) => t.plus(dec(r[column])), dec('0')).toFixed(2)).toBe(all.totals[column]);
    }
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const aged = await runInTransaction(made(own.db), { readOnly: true, isolation: 'repeatable read' }, CLERK, randomUUID(),
      (ctx) => ageing(ctx, { filter: { side: 'payable' }, limit: 200 })).finally(() => vi.useRealTimers());
    // No advance lowers what is owed (D-048); owed less advances is still the ageing's.
    expect([all.totals.outstanding, all.totals.advances]).toEqual(['300.00', '60.00']);
    expect(dec(all.totals.outstanding).minus(dec(all.totals.advances)).toFixed(2)).toBe(aged.totals.balance);
    expect(all.items.map((r) => [r.partyId, dec(r.outstanding).minus(dec(r.advances)).toFixed(2)]).toSorted()).toEqual(aged.items.map((r) => [r.partyId, r.balance]).toSorted());
    const [ledger] = await owner<{ v: string }>(`select (sum(l.credit) - sum(l.debit))::numeric(18, 2)::text v from radcore.journal_lines l
      join radcore.accounts a on a.id = l.account_id where a.system_key = 'creditors'`);
    expect(dec(all.totals.outstanding).minus(dec(all.totals.advances)).toFixed(2)).toBe(ledger?.v);

    // A filter and a page narrow the rows, never the totals.
    const due = (await get<List>(listToPay, { filter: { due: 'week' }, limit: 1 })).body;
    expect([due.items.map((r) => r.partyId), due.next, due.totals]).toEqual([[mixed], '1', all.totals]);
    expect((await get<List>(listToPay, { filter: { due: 'overdue' }, limit: 200 })).body.items.map((r) => r.partyId)).toEqual([credited, named, mixed]);
  });

  it('gives a supplier’s open bills, masking amounts without cost:read and numbers one may not read, and refuses without reports:read', async () => {
    const { named } = made(own.ids);
    const one = (await get<{ outstanding: string; bills: Bill[] }>(getToPay, { id: named })).body;
    expect(one.outstanding).toBe('75.00');
    expect(one.bills).toMatchObject([
      { table: 'opening_bills', number: 'MADE-UP-VY', due: '2026-03-15', overdue: true, open: '5.00' },
      { table: 'expenses', number: 'MADE-UP-1', due: '2026-11-16', overdue: true, open: '70.00', entryNumber: expect.stringMatching(/./) as unknown },
    ]);
    const without = (permissions: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions, ownScope });
    const masked = (await get<{ bills: Bill[] }>(getToPay, { id: named }, without(['reports:read']))).body.bills;
    expect(masked.map((b) => isMasked(b.open))).toEqual([true, true]);
    expect(masked.map((b) => b.number)).toEqual(['MADE-UP-VY', null]);
    const atOwn = (await get<{ bills: Bill[] }>(getToPay, { id: named }, without(['reports:read', 'expenses:read'], ['expenses:read']))).body.bills;
    expect(atOwn.map((b) => b.number)).toEqual(['MADE-UP-VY', null]);
    const stranger = without(['parties:read', 'payments:write']);
    expect((await get(getToPay, { id: named }, stranger)).status).toBe(403);
    expect((await get(listToPay, { filter: {}, limit: 10 }, stranger)).status).toBe(403);
    // A recorded payment applied to a Vyapar opening bill. The browser journey can't make one: the suite shares one set of
    // books, and any opening document there marks step 5 of the move from Vyapar as done.
    const paid = await payment(named, '2.00');
    const { ids: [allocation] } = await run((ctx) => allocatePayment(ctx, { id: paid, businessDate: '2026-11-30',
      lines: [{ documentTable: 'opening_bills', documentId: one.bills[0]?.id ?? '', amount: m('2.00') }] }));
    expect((await get(getToPay, { id: named })).body).toMatchObject({ outstanding: '73.00',
      bills: [{ table: 'opening_bills', open: '3.00' }, { table: 'expenses', open: '70.00' }] });
    // Taken back: the other tests read this supplier too, in any order.
    await run((ctx) => reverseAllocation(ctx, { id: allocation ?? '', businessDate: '2026-11-30', reason: 'Test clean-up' }));
    await run((ctx) => cancelPayment(ctx, { id: paid, businessDate: '2026-11-30', reason: 'Test clean-up' }));
  });

  it('lists a supplier’s unused credit and what was applied of it, and undoing puts every figure back', async () => {
    const { named } = made(own.ids);
    const advance = (await owner<{ id: string }>(`insert into radcore.opening_payments (party_id, business_date, number, document_date, total)
      values ($1, '2026-04-10', 'MADE-UP-ADV', '2026-02-01', 8) returning id`, [named]))[0]?.id ?? '';
    const posted = await run((ctx) => postEntry(ctx, { kind: 'opening', businessDate: '2026-04-10', source: { table: 'opening_payments', id: advance },
      lines: [{ account: { system: 'creditors' }, partyId: named, debit: m('8.00') }, { account: { system: 'sales' }, credit: m('8.00') }] }));
    const read = async (who?: Principal) => (await get<Party>(getToPay, { id: named }, who)).body;
    const before = await read();
    expect(before.credits).toMatchObject([{ table: 'opening_payments', id: advance, number: 'MADE-UP-ADV', amount: '8.00', left: '8.00' }]);
    expect(before.applied).toEqual([]);
    const expense = before.bills.find((b) => b.table === 'expenses');
    const { id } = await run((ctx) => applyCredit(ctx, { creditTable: 'opening_payments', creditId: advance, documentTable: 'expenses',
      documentId: expense?.id ?? '', amount: m('6.00'), businessDate: '2026-11-30' }));
    const after = await read();
    // The balance doesn't move: the bill, what's owed and overdue, and the advance all go down together.
    const less = (v: string) => dec(v).minus(dec('6')).toFixed(2);
    expect(after).toMatchObject({ outstanding: less(before.outstanding), overdue: less(before.overdue), advances: less(before.advances),
      notOnABill: before.notOnABill, credits: [{ id: advance, left: '2.00' }],
      applied: [{ id, creditId: advance, creditNumber: 'MADE-UP-ADV', documentTable: 'expenses', documentNumber: 'MADE-UP-1', amount: '6.00' }] });
    const masked = await read({ kind: 'user', userId: randomUUID(), permissions: ['reports:read'], ownScope: [] });
    expect([isMasked(masked.credits[0]?.left), isMasked(masked.applied[0]?.amount)]).toEqual([true, true]);
    await run((ctx) => reverseCreditApplication(ctx, { id, businessDate: '2026-11-30', reason: 'Applied in error' }));
    expect(await read()).toEqual(before);
    // The advance goes too, for the same reason.
    await run((ctx) => reverseEntry(ctx, { entryId: posted.id, businessDate: '2026-11-30', reason: 'Test clean-up' }));
  });
});
