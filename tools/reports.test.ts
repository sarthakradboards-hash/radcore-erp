// RAD-160 (M5-14; ADR-009 §13; RC-176) on PostgreSQL 16: the trial balance, profit and loss and balance sheet, each
// added up in the database; and the ledgers and the day book, keyset pages whose running balance carries across pages. Each test reads its own accounts' rows, since other files post to the same books; the
// totals that hold for the whole books (debits equal credits, assets equal the other side) are checked whole. A closed
// year's P&L is tools/period-lock.test.ts's, in its own database.
import { randomBytes, randomUUID } from 'node:crypto';
import {
  accountLedger, balanceSheet, cashBook, dayBook, openFinancialYear, partyLedger, postEntry, postManualJournal, profitAndLoss, profitByBill, profitByCustomer,
  reverseEntry, trialBalance, trialBalanceReport,
  type JournalLine,
} from '@radcore/lib-accounts';
import { dec, type Money } from '@radcore/lib-common';
import { loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import accountRoutes from '../apps/api/src/routes/accounts.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SNAPSHOT = { readOnly: true, isolation: 'repeatable read' } as const;
const clerk: Principal = { kind: 'user', userId: randomUUID(), permissions: [] };
const tag = () => randomBytes(6).toString('hex');
const m = (s: string) => s as Money;
const dr = (id: string, amount: string): JournalLine => ({ account: { id }, debit: m(amount) });
const cr = (id: string, amount: string): JournalLine => ({ account: { id }, credit: m(amount) });

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the report tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('the accounts reports', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const read = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, SNAPSHOT, clerk, randomUUID(), fn);
  // This file's own accounts, one of each type, made once (RC-222: set in beforeAll, never changed after).
  const own = new Map<string, string>();
  const seeded = new Map<string, string>();
  const id = (type: string) => own.get(type) ?? '';

  beforeAll(async () => {
    for (const type of ['asset', 'liability', 'equity', 'income', 'expense']) {
      const { rows: [a] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.accounts (name, type) select $1, $2 from p returning id`, [`Report ${type} ${tag()}`, type]);
      own.set(type, a?.id ?? '');
    }
    const post = (businessDate: string, lines: JournalLine[]) =>
      runInTransaction(db, WRITE, clerk, randomUUID(), (ctx) => postManualJournal(ctx, { businessDate, reason: 'Report test', lines }));
    await runInTransaction(db, WRITE, clerk, randomUUID(), (ctx) => openFinancialYear(ctx, '2026-11-01'));
    // A sale of 1,000.00 on 10 Nov, 300.00 spent on 12 Nov, 5,000.00 brought in by the owner and 200.00 borrowed on 20 Nov.
    await post('2026-11-10', [dr(id('asset'), '1000.00'), cr(id('income'), '1000.00')]);
    await post('2026-11-12', [dr(id('expense'), '300.00'), cr(id('asset'), '300.00')]);
    await post('2026-11-20', [dr(id('asset'), '5200.00'), cr(id('equity'), '5000.00'), cr(id('liability'), '200.00')]);
    // In December, a party: 400.00 owed by them brought in on 5 Dec, and 150.00 of it paid on 15 Dec.
    const { rows: [party] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.parties (name, customer, supplier, state_code) select $1, true, false, '27' from p returning id`, [`Report party ${tag()}`]);
    seeded.set('party', party?.id ?? '');
    const opening = (businessDate: string, lines: JournalLine[]) => runInTransaction(db, WRITE, clerk, randomUUID(),
      (ctx) => postEntry(ctx, { kind: 'opening', businessDate, source: { table: 'files', id: randomUUID() }, lines }));
    const debtors = (side: 'debit' | 'credit', amount: string): JournalLine => ({ account: { system: 'debtors' }, partyId: seeded.get('party') ?? '', [side]: m(amount) });
    await opening('2026-12-05', [debtors('debit', '400.00'), cr(id('equity'), '400.00')]);
    const paid = await opening('2026-12-15', [dr(id('asset'), '150.00'), debtors('credit', '150.00')]);
    seeded.set('paid', paid.id);
    // A bank account of its own under Bank: 500.00 of the sale banked on 10 Nov, and 300.00 from a second party on 20 Dec.
    const { rows: [bank] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.accounts (name, type, parent_id) select $1, 'asset', a.id from radcore.accounts a, p where a.system_key = 'bank'
      returning id`, [`Report bank ${tag()}`]);
    seeded.set('bank', bank?.id ?? '');
    const { rows: [payer] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.parties (name, customer, supplier, state_code) select $1, true, false, '27' from p returning id`, [`Report payer ${tag()}`]);
    seeded.set('payer', payer?.id ?? '');
    // Its own income account, outside `own`, so the statements' rows above keep their figures.
    const { rows: [sales] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.accounts (name, type) select $1, 'income' from p returning id`, [`Report bank sales ${tag()}`]);
    seeded.set('sales', sales?.id ?? '');
    await post('2026-11-10', [dr(bank?.id ?? '', '500.00'), cr(sales?.id ?? '', '500.00')]);
    await opening('2026-12-20', [dr(bank?.id ?? '', '300.00'), { account: { system: 'debtors' }, partyId: payer?.id ?? '', credit: m('300.00') }]);
    // A buyer's bill of its own (made up, its source an id no table holds): sales of 1,000.00 at a cost of 600.00 on
    // 10 Dec; a credit note of 100.00 with 60.00 of goods back on 11 Dec; the bill cancelled on 12 Dec.
    const { rows: [buyer] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.parties (name, customer, supplier, state_code) select $1, true, false, '27' from p returning id`, [`Report buyer ${tag()}`]);
    seeded.set('buyer', buyer?.id ?? '');
    const owe = (side: 'debit' | 'credit', amount: string): JournalLine => ({ account: { system: 'debtors' }, partyId: buyer?.id ?? '', [side]: m(amount) });
    const sys = (system: string, side: 'debit' | 'credit', amount: string): JournalLine => ({ account: { system }, [side]: m(amount) });
    // The cost's other side is an ordinary account of the test's own, not Goods Delivered Not Invoiced: with no delivery
    // lines behind it, GDNI would be off by it in the books check other files run on this database (RAD-160).
    const { rows: [goods] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.accounts (name, type) select $1, 'asset' from p returning id`, [`Report goods ${tag()}`]);
    const held = (side: 'debit' | 'credit', amount: string): JournalLine => ({ account: { id: goods?.id ?? '' }, [side]: m(amount) });
    const bill = (kind: 'invoice' | 'credit_note', table: string, id: string, businessDate: string, lines: JournalLine[]) =>
      runInTransaction(db, WRITE, clerk, randomUUID(), (ctx) => postEntry(ctx, { kind, businessDate, source: { table, id }, lines }));
    const invoiceId = randomUUID();
    seeded.set('invoice', invoiceId);
    const sold = await bill('invoice', 'invoices', invoiceId, '2026-12-10', [owe('debit', '1000.00'), sys('sales', 'credit', '1000.00'),
      sys('cogs', 'debit', '600.00'), held('credit', '600.00')]);
    const noteId = randomUUID();
    seeded.set('note', noteId);
    await bill('credit_note', 'credit_notes', noteId, '2026-12-11', [sys('sales', 'debit', '100.00'), owe('credit', '100.00'),
      held('debit', '60.00'), sys('cogs', 'credit', '60.00')]);
    await runInTransaction(db, WRITE, clerk, randomUUID(), (ctx) => reverseEntry(ctx, { entryId: sold.id, businessDate: '2026-12-12', reason: 'Cancelled' }));
  });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  const mine = <T extends { accountId: string }>(rows: readonly T[]) => rows.filter((r) => [...own.values()].includes(r.accountId));

  it('shows each account’s balance on its side as at a date, with equal totals that agree with the books check', async () => {
    const { r, books } = await read(async (ctx) => ({ r: await trialBalanceReport(ctx, { asAt: '2026-11-15' }), books: await trialBalance(ctx, '2026-11-15') }));
    expect(mine(r.accounts).map((a) => [a.accountId, a.debit, a.credit])).toEqual(expect.arrayContaining([
      [id('asset'), '700.00', '0.00'], [id('income'), '0.00', '1000.00'], [id('expense'), '300.00', '0.00']]));
    // Nothing on the liability or the owner's account by then, so neither is listed.
    expect(mine(r.accounts)).toHaveLength(3);
    expect(r.totals.debit).toBe(r.totals.credit);
    expect(dec(books.debit).eq(dec(books.credit))).toBe(true);
  });

  it('adds up income and expenses over the dates, and refuses a first day after the last', async () => {
    const r = await read((ctx) => profitAndLoss(ctx, { from: '2026-11-01', to: '2026-11-30' }));
    expect([mine(r.income).map((a) => [a.accountId, a.amount]), mine(r.expenses).map((a) => [a.accountId, a.amount])])
      .toEqual([[[id('income'), '1000.00']], [[id('expense'), '300.00']]]);
    expect(dec(r.totals.income).minus(dec(r.totals.expenses)).toFixed(2)).toBe(r.totals.profit);
    // Before the sale, none of it.
    expect(mine((await read((ctx) => profitAndLoss(ctx, { from: '2026-11-01', to: '2026-11-09' }))).income)).toEqual([]);
    await expect(read((ctx) => profitAndLoss(ctx, { from: '2026-11-30', to: '2026-11-01' }))).rejects.toMatchObject({ code: 'from_after_to' });
  });

  it('balances the assets against liabilities, equity and the profit not yet closed', async () => {
    const r = await read((ctx) => balanceSheet(ctx, { asAt: '2026-11-30' }));
    expect([mine(r.assets), mine(r.liabilities), mine(r.equity)].map((xs) => xs.map((a) => [a.accountId, a.amount])))
      .toEqual([[[id('asset'), '5900.00']], [[id('liability'), '200.00']], [[id('equity'), '5000.00']]]);
    const t = r.totals;
    expect(dec(t.liabilities).plus(dec(t.equity)).plus(dec(t.profitNotClosed)).toFixed(2)).toBe(t.assets);
  });

  it('pages an account’s ledger with a running balance, the second page opening at the first page’s close', async () => {
    const filter = { accountId: id('asset'), from: '2026-11-11', to: '2026-12-31' };
    const first = await read((ctx) => accountLedger(ctx, { filter, limit: 2 }));
    const second = await read((ctx) => accountLedger(ctx, { filter, limit: 2, after: first.next ?? '' }));
    // The 1,000.00 sale on 10 Nov is before the range: the opening balance.
    expect([first.opening, first.closing, first.totals]).toEqual(['1000.00', '6050.00', { debit: '5350.00', credit: '300.00' }]);
    expect(first.items.map((l) => [l.businessDate, l.debit, l.credit, l.balance])).toEqual([
      ['2026-11-12', '0.00', '300.00', '700.00'], ['2026-11-20', '5200.00', '0.00', '5900.00']]);
    expect([second.items.map((l) => [l.businessDate, l.balance]), second.next, second.opening]).toEqual([[['2026-12-15', '6050.00']], null, '1000.00']);
    await expect(read((ctx) => accountLedger(ctx, { filter: { ...filter, accountId: randomUUID() }, limit: 2 })))
      .rejects.toMatchObject({ code: 'not_found' });
  });

  it('shows a party’s lines on every account, positive while they owe', async () => {
    const r = await read((ctx) => partyLedger(ctx, { filter: { partyId: seeded.get('party') ?? '', from: '2026-12-01', to: '2026-12-31' }, limit: 1 }));
    const rest = await read((ctx) => partyLedger(ctx, { filter: { partyId: seeded.get('party') ?? '', from: '2026-12-01', to: '2026-12-31' }, limit: 1,
      after: r.next ?? '' }));
    expect([...r.items, ...rest.items].map((l) => [l.businessDate, l.accountName, l.balance])).toEqual([
      ['2026-12-05', 'Debtors', '400.00'], ['2026-12-15', 'Debtors', '250.00']]);
    expect([r.opening, r.closing, rest.next]).toEqual(['0.00', '250.00', null]);
  });

  it('lists the day’s entries with their lines, a page at a time, and the range’s totals', async () => {
    const pages: Awaited<ReturnType<typeof dayBook>>[] = [];
    for (let after: string | null = null, i = 0; i === 0 || (after !== null && i < 50); i++) {
      const from: string | null = after;
      const page: Awaited<ReturnType<typeof dayBook>> = await read((ctx) => dayBook(ctx, { filter: { from: '2026-12-15', to: '2026-12-15' }, limit: 20, ...(from === null ? {} : { after: from }) }));
      pages.push(page);
      after = page.next;
    }
    const entry = pages.flatMap((p) => p.items).find((e) => e.entryId === seeded.get('paid'));
    expect(entry?.lines.map((l) => [l.accountName, l.debit, l.credit])).toEqual([[expect.stringMatching(/^Report asset/), '150.00', '0.00'], ['Debtors', '0.00', '150.00']]);
    expect(pages.flatMap((p) => p.items).every((e) => e.businessDate === '2026-12-15')).toBe(true);
    const totals = pages[0]?.totals;
    expect(totals?.debit).toBe(totals?.credit);
  });

  // RAD-278 D-045 (ADR-009 §13): a day's entries read in the order they were saved, two of one save included.
  it('lists a day’s entries in the order they were saved, across pages, in the ledger and the day book', async () => {
    const [a, b] = await Promise.all(['Order in', 'Order out'].map(async (name) => (await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.accounts (name, type) select $1, 'asset' from p returning id`, [`${name} ${tag()}`])).rows[0]?.id ?? ''));
    const day = '2027-01-15';
    const post = (ctx: Ctx, amount: string) => postManualJournal(ctx, { businessDate: day, reason: 'Order test', lines: [dr(a ?? '', amount), cr(b ?? '', amount)] });
    for (const pair of [['1.00', '2.00'], ['3.00', '4.00'], ['5.00', '6.00']]) {
      await runInTransaction(db, WRITE, clerk, randomUUID(), async (ctx) => { for (const amount of pair) await post(ctx, amount); });
    }
    const filter = { accountId: a ?? '', from: day, to: day };
    const lines: Awaited<ReturnType<typeof accountLedger>>['items'] = [];
    for (let after: string | null = null, i = 0; i === 0 || (after !== null && i < 10); i++) {
      const from: string | null = after;
      const page: Awaited<ReturnType<typeof accountLedger>> = await read((ctx) => accountLedger(ctx, { filter, limit: 2, ...(from === null ? {} : { after: from }) }));
      lines.push(...page.items);
      after = page.next;
    }
    expect(lines.map((l) => [l.debit, l.balance])).toEqual([['1.00', '1.00'], ['2.00', '3.00'], ['3.00', '6.00'], ['4.00', '10.00'], ['5.00', '15.00'], ['6.00', '21.00']]);
    const book = await read((ctx) => dayBook(ctx, { filter: { from: day, to: day }, limit: 50 }));
    const ours = new Set(lines.map((l) => l.entryId));
    expect(book.items.filter((e) => ours.has(e.entryId)).map((e) => e.entryId)).toEqual(lines.map((l) => l.entryId));
  });

  it('reads the cash and bank book as a ledger with each entry’s other side, for a money account only', async () => {
    const r = await read((ctx) => cashBook(ctx, { filter: { accountId: seeded.get('bank') ?? '', from: '2026-11-01', to: '2026-12-31' }, limit: 10 }));
    const payer = (await su.query<{ name: string }>('select name from radcore.parties where id = $1', [seeded.get('payer')])).rows[0]?.name;
    const income = (await su.query<{ name: string }>('select name from radcore.accounts where id = $1', [seeded.get('sales')])).rows[0]?.name;
    // The sale's other side is the income account; the party's receipt names the party, not Debtors.
    expect(r.items.map((l) => [l.businessDate, l.debit, l.balance, l.otherSide])).toEqual([
      ['2026-11-10', '500.00', '500.00', income], ['2026-12-20', '300.00', '800.00', payer]]);
    expect([r.opening, r.closing, r.next]).toEqual(['0.00', '800.00', null]);
    await expect(read((ctx) => cashBook(ctx, { filter: { accountId: id('asset'), from: '2026-11-01', to: '2026-12-31' }, limit: 10 })))
      .rejects.toMatchObject({ code: 'not_money_account' });
  });

  it('reads profit by bill, each entry on its own day, and by customer, from Sales and Cost of Goods Sold, costs masked without cost:read', async () => {
    const range = { from: '2026-12-10', to: '2026-12-12' };
    const rows: Awaited<ReturnType<typeof profitByBill>>['items'] = [];
    for (let after: string | null = null, i = 0; i === 0 || (after !== null && i < 50); i++) {
      const from: string | null = after;
      const page: Awaited<ReturnType<typeof profitByBill>> = await read((ctx) => profitByBill(ctx, { filter: range, limit: 50, ...(from === null ? {} : { after: from }) }));
      rows.push(...page.items);
      after = page.next;
    }
    const mine = rows.filter((r) => r.source.id === seeded.get('invoice') || r.source.id === seeded.get('note'));
    // The bill, the note, and the bill's cancellation on its own day, which takes the bill's figures back.
    expect(mine.map((r) => [r.businessDate, r.source.table, r.sales, r.cost, r.profit, r.partyId])).toEqual([
      ['2026-12-10', 'invoices', '1000.00', '600.00', '400.00', seeded.get('buyer')], ['2026-12-11', 'credit_notes', '-100.00', '-60.00', '-40.00', seeded.get('buyer')],
      ['2026-12-12', 'invoices', '-1000.00', '-600.00', '-400.00', seeded.get('buyer')]]);
    const customers = await read((ctx) => profitByCustomer(ctx, { filter: range, limit: 200 }));
    expect(customers.items.find((c) => c.partyId === seeded.get('buyer'))).toMatchObject({ sales: '-100.00', cost: '-60.00', profit: '-40.00' });
    const t = customers.totals;
    expect(dec(String(t.sales)).minus(dec(String(t.cost))).toFixed(2)).toBe(t.profit);
    // Over the real route, someone without cost:read sees the sales and neither the cost nor the profit.
    const cfg = loadConfig(testSettings(), 'api');
    const viewer: Principal = { kind: 'user', userId: randomUUID(), permissions: ['reports:read'] };
    const server = await listen(createApp(cfg, { info: () => undefined, error: () => undefined }, { db, authenticate: async () => viewer, routes: accountRoutes }),
      0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/reports/profit-by-customer?input=${encodeURIComponent(JSON.stringify({ filter: range, limit: 200 }))}`,
        { headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin' } });
      const body = await res.json() as { items: { partyId: string; sales: unknown; cost: unknown; profit: unknown }[] };
      const row = body.items.find((c) => c.partyId === seeded.get('buyer'));
      const masked = (x: unknown) => typeof x === 'object' && x !== null && 'masked' in x;
      expect([res.status, row?.sales, masked(row?.cost), masked(row?.profit)]).toEqual([200, '-100.00', true, true]);
    } finally {
      await server.stop();
    }
  });

  // auditor-2 on #513: the customers add up to the totals, every bill naming its customer on its Debtors line. In a
  // year of its own (2033-34), so no other file's bill is in the range, and in one snapshot.
  it('adds the customers up to the totals over a range', async () => {
    await runInTransaction(db, WRITE, clerk, randomUUID(), (ctx) => openFinancialYear(ctx, '2033-04-01'));
    const buyers = await Promise.all(['A', 'B'].map(async (n) => (await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.parties (name, customer, state_code) select $1, true, '27' from p returning id`, [`Report sum ${n} ${tag()}`])).rows[0]?.id ?? ''));
    const { rows: [goods] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.accounts (name, type) select $1, 'asset' from p returning id`, [`Report sum goods ${tag()}`]);
    const line = (account: JournalLine['account'], side: 'debit' | 'credit', amount: string, partyId?: string): JournalLine =>
      ({ account, [side]: m(amount), ...(partyId === undefined ? {} : { partyId }) });
    for (const [i, [buyer, sale, cost]] of ([[buyers[0], '700.00', '400.00'], [buyers[1], '300.00', '250.00'], [buyers[0], '90.00', '0.00']] as const).entries()) {
      await runInTransaction(db, WRITE, clerk, randomUUID(), (ctx) => postEntry(ctx, { kind: 'invoice', businessDate: `2033-05-1${i}`,
        source: { table: 'invoices', id: randomUUID() }, lines: [line({ system: 'debtors' }, 'debit', sale, buyer), line({ system: 'sales' }, 'credit', sale),
          ...(cost === '0.00' ? [] : [line({ system: 'cogs' }, 'debit', cost), line({ id: goods?.id ?? '' }, 'credit', cost)])] }));
    }
    const range = { from: '2033-05-01', to: '2033-05-31' };
    const { items, totals } = await read(async (ctx) => {
      const all: Awaited<ReturnType<typeof profitByCustomer>>['items'] = [];
      let first: Awaited<ReturnType<typeof profitByCustomer>> | undefined;
      for (let after: string | null = null, i = 0; i === 0 || (after !== null && i < 50); i++) {
        const from: string | null = after;
        const page: Awaited<ReturnType<typeof profitByCustomer>> = await profitByCustomer(ctx, { filter: range, limit: 1, ...(from === null ? {} : { after: from }) });
        first ??= page;
        all.push(...page.items);
        after = page.next;
      }
      return { items: all, totals: first?.totals };
    });
    // A's two bills (790.00 at 400.00), B's one (300.00 at 250.00), and the totals their sum.
    expect(items.map((r) => [r.partyId, r.sales, r.cost, r.profit]).toSorted()).toEqual([[buyers[0], '790.00', '400.00', '390.00'],
      [buyers[1], '300.00', '250.00', '50.00']].toSorted());
    const sum = (k: 'sales' | 'cost' | 'profit') => items.reduce((t, r) => t.plus(dec(String(r[k]))), dec('0')).toFixed(2);
    expect([sum('sales'), sum('cost'), sum('profit')]).toEqual([totals?.sales, totals?.cost, totals?.profit]);
  });
});
