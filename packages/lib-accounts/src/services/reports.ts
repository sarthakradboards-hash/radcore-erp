// The accounts statements (M5-14, RAD-160; ADR-009 §13; RC-176): the trial balance, profit and loss, and the balance
// sheet. Each is one grouped read of journal_lines by account, added up in the database; the route's REPEATABLE READ
// snapshot keeps its figures together (ADR-006 §7).
import { accounts, accountsTx, journalLines } from '@radcore/db/accounts';
import { ACCOUNT_TYPES, dec, indiaDate, roundMoney, type Decimal } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, gte, inArray, lte, ne, sum, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { balanceSheetContract, profitAndLossContract, trialBalanceContract } from '../contract-reports.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

const today = () => indiaDate(new Date());
const accountType = z.enum(ACCOUNT_TYPES);

/** Each account's debits less credits over the lines `where` picks, with what a statement shows of it: one grouped read. */
async function byAccount(ctx: Ctx, where: SQL | undefined) {
  const rows = await accountsTx(ctx).select({ accountId: accounts.id, code: accounts.code, name: accounts.name, type: accounts.type,
    parentId: accounts.parentId, debit: sum(journalLines.debit), credit: sum(journalLines.credit) })
    .from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId)).where(where)
    .groupBy(accounts.id).orderBy(asc(accounts.code), asc(accounts.nameKey), asc(accounts.id));
  return rows.map(({ debit, credit, ...a }) => ({ ...a, type: accountType.parse(a.type), net: dec(debit ?? '0').minus(dec(credit ?? '0')) }));
}
type Row = Awaited<ReturnType<typeof byAccount>>[number];

const shown = (r: Row) => ({ accountId: r.accountId, code: r.code, name: r.name, type: r.type, parentId: r.parentId });
const total = (xs: readonly { amount: string }[]) => roundMoney(xs.reduce((s: Decimal, x) => s.plus(dec(x.amount)), dec('0')));
// An account's balance on its usual side: debits less credits for assets and expenses, credits less debits otherwise.
const amounts = (rows: readonly Row[], debitSide: boolean) => rows.filter((r) => !r.net.isZero())
  .map((r) => ({ ...shown(r), amount: roundMoney(debitSide ? r.net : r.net.neg()) }));

/** GET /reports/trial-balance: every account's balance as at the date, on its side. */
export async function trialBalanceReport(ctx: Ctx, input: In<typeof trialBalanceContract>): Promise<Out<typeof trialBalanceContract>> {
  const asAt = input.asAt ?? today();
  const rows = (await byAccount(ctx, lte(journalLines.businessDate, asAt))).filter((r) => !r.net.isZero())
    .map((r) => ({ ...shown(r), debit: roundMoney(r.net.gt(0) ? r.net : dec('0')), credit: roundMoney(r.net.lt(0) ? r.net.neg() : dec('0')) }));
  return { asAt, accounts: rows,
    totals: { debit: total(rows.map((r) => ({ amount: r.debit }))), credit: total(rows.map((r) => ({ amount: r.credit }))) } };
}

/** GET /reports/profit-and-loss: the income and expense accounts' movement over the dates, without any year_close entry
 * or its reversal, both of kind year_close (ADR-009 §6). */
export async function profitAndLoss(ctx: Ctx, { from, to }: In<typeof profitAndLossContract>): Promise<Out<typeof profitAndLossContract>> {
  if (from > to) throw new AppError('from_after_to', 'The report’s first day is after its last');
  const rows = await byAccount(ctx, and(gte(journalLines.businessDate, from), lte(journalLines.businessDate, to),
    ne(journalLines.entryKind, 'year_close'), inArray(accounts.type, ['income', 'expense'])));
  const income = amounts(rows.filter((r) => r.type === 'income'), false);
  const expenses = amounts(rows.filter((r) => r.type === 'expense'), true);
  const totals = { income: total(income), expenses: total(expenses) };
  return { from, to, income, expenses, totals: { ...totals, profit: roundMoney(dec(totals.income).minus(dec(totals.expenses))) } };
}

/** GET /reports/balance-sheet: the balance-sheet accounts as at the date, and what income and expenses hold to that date,
 * the profit not yet closed into Retained Earnings. */
export async function balanceSheet(ctx: Ctx, input: In<typeof balanceSheetContract>): Promise<Out<typeof balanceSheetContract>> {
  const asAt = input.asAt ?? today();
  const rows = await byAccount(ctx, lte(journalLines.businessDate, asAt));
  const of = (type: string) => rows.filter((r) => r.type === type);
  const assets = amounts(of('asset'), true);
  const liabilities = amounts(of('liability'), false);
  const equity = amounts(of('equity'), false);
  const profitNotClosed = roundMoney(rows.filter((r) => r.type === 'income' || r.type === 'expense')
    .reduce((s: Decimal, r) => s.minus(r.net), dec('0')));
  return { asAt, assets, liabilities, equity,
    totals: { assets: total(assets), liabilities: total(liabilities), equity: total(equity), profitNotClosed } };
}
