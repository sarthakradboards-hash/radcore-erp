// RAD-160 (M5-14; ADR-009 §13; RC-176) on PostgreSQL 16: the trial balance, profit and loss and balance sheet, each
// added up in the database. Each test reads its own accounts' rows, since other files post to the same books; the
// totals that hold for the whole books (debits equal credits, assets equal the other side) are checked whole. A closed
// year's P&L is tools/period-lock.test.ts's, in its own database.
import { randomBytes, randomUUID } from 'node:crypto';
import { balanceSheet, openFinancialYear, postManualJournal, profitAndLoss, trialBalance, trialBalanceReport, type JournalLine } from '@radcore/lib-accounts';
import { dec, type Money } from '@radcore/lib-common';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SNAPSHOT = { readOnly: true, isolation: 'repeatable read' } as const;
const clerk: Principal = { kind: 'user', userId: randomUUID(), permissions: [] };
const tag = () => randomBytes(3).toString('hex');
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
});
