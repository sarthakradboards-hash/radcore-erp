// Step 4 of moving from Vyapar (M5-16, RAD-162; ADR-009 §14): the account balances, from a sheet with one row per
// account, once the opening stock is committed: cash, each bank, loans, capital, and the GST credit brought forward by
// head (GL-057). A commit makes an opening-balances document of kind `balances` for a second person to approve, as the
// opening stock's is (./opening.ts holds the approval and asks for it); approving posts one opening entry, each account
// on its side and Opening Balance Equity the difference, dated the day before the cut-over.
// Not here: a party's balance, which comes in bill by bill with its open documents (RAD-166), the opening stock (step
// 3's), and TDS Payable, whose deductions come in as rows of their own (§4) with the TDS so far. TDS Receivable comes
// in here as one total (the architect on RAD-166): RadCore keeps it as one.
// An account is found by its code, else by its name whatever its case or spacing, against lib-accounts' chart (accounts
// are its tables: ADR-002 §4), read once.
import { openingBalanceAccounts, openingBalances, stockTx } from '@radcore/db/stock';
import { dec, type In, type Money, type Out, roundMoney } from '@radcore/lib-common';
import { chartOfAccounts, holdPeriod, JOURNAL_SERIES, OPENING_SERIES, postEntry, type JournalLine } from '@radcore/lib-accounts';
import {
  amountCell, AppError, type Ctx, cursorOf, holdSeries, insertOne, type ImportRow, nextNumber, pageRows, principalId, type RowError,
} from '@radcore/lib-platform';
import { and, asc, count, eq, gt, inArray, sum } from 'drizzle-orm';
import { z } from 'zod';
import type { listOpeningBalanceAccounts } from '../contract/opening.ts';
import { openingDate } from './opening-gate.ts';

// An amount to the paise, not below nothing; a blank cell is nothing on that side.
const side = z.string().trim().transform((v) => (v === '' ? '0' : v)).pipe(amountCell())
  .refine((v) => !v.startsWith('-'), 'Write the amount on its own side, not below nothing')
  .refine((v) => /^-?[0-9]+(\.[0-9]{1,2})?$/.test(v), 'Write the amount to the paise, such as 25000.50');

/** An account-balances sheet's row, by its column names. */
export const BalancesRow = z.object({
  'Account': z.string().trim().min(1, 'Name the account by its code or its name').max(120),
  'Debit': side,
  'Credit': side,
});
type BalancesRow = z.output<typeof BalancesRow>;

// What an account whose balance comes in some other way says instead (its control kind, ADR-006 §2).
const ELSEWHERE: Readonly<Record<string, string>> = {
  party: 'A party’s balance comes in with its unpaid bills, not as an account’s',
  stock: 'Stock in Hand comes from the opening stock step',
  gdni: 'Goods delivered not invoiced come in with the open documents',
  grni: 'Goods received not invoiced come in with the open documents',
  tds: 'TDS on suppliers comes in with the TDS so far. Deposit salary TDS before the cut-over',
  payroll: 'Payroll balances come in with payroll',
  opening: 'Opening Balance Equity takes the difference itself: leave it out',
  year_close: 'This account only takes a year’s close',
};

// Both sides keyed the same way here, so a cell and an account's name can't disagree on what a space is.
const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
type Chart = Awaited<ReturnType<typeof chartOfAccounts>>['items'];
// By the key, never the whole `tds` control kind: TDS Payable taken here would fail the books check.
const takesBalance = (a: Chart[number]) => a.controlKind === 'none' || a.controlKind === 'gst' || a.systemKey === 'tds_receivable';
const takesOpening = (a: Chart[number]) => a.active && takesBalance(a);
// TCS Payable is of the `tds` kind too, and nothing here could ever pay it.
const refusal = (a: Chart[number]) => (a.systemKey === 'tcs_payable' ? 'Pay TCS before the cut-over and record it in Vyapar: RadCore can’t pay an opening balance'
  : ELSEWHERE[a.controlKind] ?? 'This account takes no opening line');
async function accountsOf(ctx: Ctx): Promise<{ find: (row: BalancesRow) => Chart[number] | undefined; ambiguous: (row: BalancesRow) => boolean;
  byId: Map<string, Chart[number]> }> {
  const chart = (await chartOfAccounts(ctx)).items;
  const byCode = new Map(chart.filter((a) => a.code !== null).map((a) => [a.code, a]));
  // Two accounts whose names key alike (another case, a no-break space) are a name that names neither: use its code.
  const named = Map.groupBy(chart, (a) => nameKey(a.name));
  const shared = new Set([...named].filter(([, as]) => as.length > 1).map(([k]) => k));
  return {
    find: (row) => byCode.get(row['Account'].toUpperCase()) ?? (shared.has(nameKey(row['Account'])) ? undefined : named.get(nameKey(row['Account']))?.[0]),
    ambiguous: (row) => !byCode.has(row['Account'].toUpperCase()) && shared.has(nameKey(row['Account'])),
    byId: new Map(chart.map((a) => [a.id, a])),
  };
}

/** Each row's account there, in use and taking an opening line, once; and an amount on one side only. */
export async function checkBalances(ctx: Ctx, rows: readonly ImportRow<BalancesRow>[]): Promise<RowError[]> {
  const { find, ambiguous } = await accountsOf(ctx);
  const seen = new Set<string>();
  return rows.flatMap(({ row, value: v }) => {
    const out: RowError[] = [];
    const a = find(v);
    if (a === undefined) {
      out.push({ row, column: 'Account', message: ambiguous(v) ? 'Two accounts have this name: write its code instead' : 'There’s no account with this code or name' });
    } else if (!a.active) out.push({ row, column: 'Account', message: 'This account is switched off' });
    else if (!takesBalance(a)) out.push({ row, column: 'Account', message: refusal(a) });
    // Nothing in the app could correct it later: no journal posts to this account.
    else if (a.systemKey === 'tds_receivable' && !dec(v['Credit']).isZero()) out.push({ row, column: 'Credit', message: 'TDS Receivable is owed to us: write it as a Debit' });
    else if (seen.has(a.id)) out.push({ row, column: 'Account', message: 'This account is on another row: give it one row' });
    if (a !== undefined) seen.add(a.id);
    const [debit, credit] = [dec(v['Debit']), dec(v['Credit'])];
    if (debit.isZero() === credit.isZero()) {
      out.push({ row, column: debit.isZero() ? 'Debit' : 'Credit', message: 'Write the balance as a debit or a credit, one of them' });
    }
    return out;
  });
}

/** The account-balances document and its lines as the file gave them; answers its id, for its approval request. */
export async function writeBalances(ctx: Ctx, rows: readonly ImportRow<BalancesRow>[]): Promise<string> {
  const { find } = await accountsOf(ctx);
  const tx = stockTx(ctx);
  const doc = await insertOne(tx.insert(openingBalances).values({ kind: 'balances', businessDate: openingDate(ctx) }).returning({ id: openingBalances.id }));
  const lines = rows.map(({ value: v }, n) => {
    const a = find(v);
    if (a === undefined) throw new Error('A checked row lost its account');
    return { openingId: doc.id, lineNo: n + 1, accountId: a.id, debit: roundMoney(v['Debit']), credit: roundMoney(v['Credit']) };
  });
  for (let i = 0; i < lines.length; i += 1000) await tx.insert(openingBalanceAccounts).values(lines.slice(i, i + 1000));
  return doc.id;
}

/** A document's account lines, as posting and its approval's digest read them. */
export async function balanceLines(ctx: Ctx, id: string) {
  return stockTx(ctx).select({ lineNo: openingBalanceAccounts.lineNo, accountId: openingBalanceAccounts.accountId, debit: openingBalanceAccounts.debit,
    credit: openingBalanceAccounts.credit }).from(openingBalanceAccounts).where(eq(openingBalanceAccounts.openingId, id))
    .orderBy(asc(openingBalanceAccounts.lineNo));
}

/** Posts approved account balances: the period, the lines judged again (an account switched off or made a control
 * one since), then the journal's and OB's turns and the number, then one opening entry, Opening Balance Equity the
 * difference. */
export async function postBalances(ctx: Ctx, id: string, businessDate: string): Promise<void> {
  await holdPeriod(ctx, businessDate);
  const lines = await balanceLines(ctx, id);
  const { byId } = await accountsOf(ctx);
  const off = lines.find((l) => { const a = byId.get(l.accountId); return a === undefined || !takesOpening(a); });
  if (off !== undefined) throw new AppError('opening_changed', `Line ${String(off.lineNo)}’s account changed since the import: reject this and import it again`);
  await holdSeries(ctx, [JOURNAL_SERIES, OPENING_SERIES]);
  const number = await nextNumber(ctx, OPENING_SERIES, businessDate);
  const debit = lines.reduce((t, l) => t.plus(dec(l.debit)), dec('0'));
  const credit = lines.reduce((t, l) => t.plus(dec(l.credit)), dec('0'));
  const equity = debit.minus(credit);
  const entryLines: JournalLine[] = [
    ...lines.map((l): JournalLine => (dec(l.debit).isZero() ? { account: { id: l.accountId }, credit: roundMoney(l.credit) }
      : { account: { id: l.accountId }, debit: roundMoney(l.debit) })),
    ...(equity.isZero() ? [] : [equity.isPositive() ? { account: { system: 'opening_equity' }, credit: roundMoney(equity) }
      : { account: { system: 'opening_equity' }, debit: roundMoney(equity.neg()) }]),
  ];
  const entry = await postEntry(ctx, { kind: 'opening', businessDate, source: { table: 'opening_balances', id }, lines: entryLines });
  await stockTx(ctx).update(openingBalances).set({ status: 'posted', number, postedEntryId: entry.id, decidedAt: new Date(),
    decidedBy: principalId(ctx.principal) }).where(eq(openingBalances.id, id));
}

/** Each account-balances document's debits and credits, and what Opening Balance Equity takes (a credit above zero). */
export async function balanceTotals(ctx: Ctx, ids: readonly string[]): Promise<Map<string, { lines: number; debit: Money; credit: Money; equity: Money }>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: openingBalanceAccounts.openingId, lines: count(), debit: sum(openingBalanceAccounts.debit),
    credit: sum(openingBalanceAccounts.credit) }).from(openingBalanceAccounts).where(inArray(openingBalanceAccounts.openingId, [...ids]))
    .groupBy(openingBalanceAccounts.openingId);
  return new Map(rows.map((r) => [r.id, { lines: r.lines, debit: roundMoney(r.debit ?? '0'), credit: roundMoney(r.credit ?? '0'),
    equity: roundMoney(dec(r.debit ?? '0').minus(dec(r.credit ?? '0'))) }]));
}

export const LINE_KEY = z.object({ lineNo: z.number().int().positive() });
/** GET /opening-balances/:id/accounts: in file order. */
export async function openingBalanceAccountsPage(ctx: Ctx, input: In<typeof listOpeningBalanceAccounts>): Promise<Out<typeof listOpeningBalanceAccounts>> {
  const key = cursorOf(LINE_KEY, input.after);
  const rows = await stockTx(ctx).select({ lineNo: openingBalanceAccounts.lineNo, accountId: openingBalanceAccounts.accountId,
    debit: openingBalanceAccounts.debit, credit: openingBalanceAccounts.credit }).from(openingBalanceAccounts)
    .where(and(eq(openingBalanceAccounts.openingId, input.id), key === undefined ? undefined : gt(openingBalanceAccounts.lineNo, key.lineNo)))
    .orderBy(asc(openingBalanceAccounts.lineNo)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ lineNo: last.lineNo }));
  const { byId } = await accountsOf(ctx);
  return { items: page.map((r) => ({ ...r, code: byId.get(r.accountId)?.code ?? null, name: byId.get(r.accountId)?.name ?? '',
    debit: roundMoney(r.debit), credit: roundMoney(r.credit) })),
    next };
}
