// A filed 3B settled in the books (M5-07, RAD-164; ADR-010 §4, §7, §8; F30, F31): marking 3B filed posts, in the same
// save, a `gst_settlement` entry from its 6.1, dated the filing day and sourced from the filing row, so undoing the
// filing reverses it. lib-gst works the figures out (gstr3bOf); this books them. The cash it uses comes from the GST Cash
// Ledger: the payments' heads, less what earlier live settlements used, refused short by head (`cash_ledger_short`).
//   locks: markFiling's (the filed-month row FOR UPDATE, so payments wait) → the filing row → the journal's series
import { accountsTx, gstAdjustments, gstFilings, gstPayments, journalEntries } from '@radcore/db/accounts';
import { dec, roundMoney, type Decimal, type Money } from '@radcore/lib-common';
import { gstr3bOf, shortfall, timeBarredCredit } from '@radcore/lib-gst';
import { AppError, holdSeries, type Ctx } from '@radcore/lib-platform';
import { and, eq, isNull, lte, sum } from 'drizzle-orm';
import { JOURNAL_SERIES, postEntry, reverseEntry, type JournalLine } from './journal.ts';

const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
type Head = (typeof HEADS)[number];
export type Heads = Record<Head, Money>;
type Gstr3b = Awaited<ReturnType<typeof gstr3bOf>>;
const nil = (): Heads => ({ igst: roundMoney('0'), cgst: roundMoney('0'), sgst: roundMoney('0'), cess: roundMoney('0') });
const plus = (...xs: readonly Heads[]): Heads => {
  const out = nil();
  for (const h of HEADS) out[h] = roundMoney(xs.reduce<Decimal>((s, x) => s.plus(dec(x[h])), dec('0')));
  return out;
};
const total = (x: Heads): Decimal => HEADS.reduce<Decimal>((s, h) => s.plus(dec(x[h])), dec('0'));

/** What a filed 3B's settlement uses of the GST Cash Ledger, by head: 6.1's cash (reverse charge's included), and the
 * interest and late fee entered from the portal (5.1). */
const cashUsedBy = (t61: Gstr3b['t61'], interest: Heads, lateFee: Heads): Heads => plus(t61.cash as Heads, interest, lateFee);

/** F30's entry from a 3B (ADR-010 §8): Dr Output GST by head (the month's liability) and RCM Payable (its reverse-charge
 * tax); the reverse-charge credit moved from RCM Credit Pending to Input GST (§4, F31); Cr Input GST by head for the
 * credit 6.1 used, Cr GST Cash Ledger for the cash; and interest and late fee from the cash ledger. Pure, so F30 and
 * F31 are its unit tests. */
export function settlementLines(g: Pick<Gstr3b, 't4' | 't61'>, interest: Heads, lateFee: Heads): JournalLine[] {
  const t = g.t61;
  const used = nil();
  for (const from of HEADS) used[from] = roundMoney(HEADS.reduce<Decimal>((s, to) => s.plus(dec(t.paid[from][to])), dec('0')));
  const rcmCredit = plus(g.t4.a2 as Heads, g.t4.a3 as Heads);
  const cash = cashUsedBy(t, interest, lateFee);
  const lines: JournalLine[] = [];
  const add = (system: string, side: 'debit' | 'credit', amount: Decimal) => {
    if (amount.gt(0)) lines.push({ account: { system }, [side]: roundMoney(amount) } as JournalLine);
  };
  // 6.1's tax payable holds, beside the sales' tax, any head's 4(C) plus 4(D)(1) below 0 (reversals beyond its own
  // credit, the architect on RAD-155): that part is credit given back, Dr Input GST, paid by credit or cash below.
  const short = shortfall(plus(g.t4.c as Heads, g.t4.d1 as Heads));
  // The sales' part, floored at 0 by the set-off: a month of notes only leaves its debit on Output GST.
  for (const h of HEADS) {
    const sales = dec(t.liability[h]).minus(dec(short[h]));
    add(`output_${h}`, 'debit', sales.isNegative() ? dec('0') : sales);
  }
  for (const h of HEADS) add(`input_${h}`, 'debit', dec(short[h]));
  for (const h of HEADS) add(`rcm_${h}`, 'debit', dec(t.reverseCharge[h]));
  for (const h of HEADS) add(`input_${h}`, 'debit', dec(rcmCredit[h]));
  add('rcm_credit_pending', 'credit', total(rcmCredit));
  for (const h of HEADS) add(`input_${h}`, 'credit', dec(used[h]));
  // The month's 4(B)(2) reversals and 4(D)(1) reclaims (ADR-010 §6): credit moved to ITC Reversed, or back from it.
  for (const h of HEADS) add(`input_${h}`, 'credit', dec(g.t4.b2[h]));
  add('itc_reversed', 'debit', total(g.t4.b2 as Heads));
  for (const h of HEADS) add(`input_${h}`, 'debit', dec(g.t4.d1[h]));
  add('itc_reversed', 'credit', total(g.t4.d1 as Heads));
  add('gst_interest', 'debit', total(interest));
  add('gst_late_fee', 'debit', total(lateFee));
  add('gst_cash_ledger', 'credit', total(cash));
  return lines;
}

/** The GST Cash Ledger by head as at `on` (or as it stands): every payment not cancelled dated through it, less the cash
 * every live 3B settlement used. */
export async function cashLedger(ctx: Ctx, on?: string): Promise<Heads> {
  const tx = accountsTx(ctx);
  const [paid] = await tx.select({ igst: sum(gstPayments.igst), cgst: sum(gstPayments.cgst), sgst: sum(gstPayments.sgst), cess: sum(gstPayments.cess) })
    .from(gstPayments).where(and(isNull(gstPayments.cancelledAt), on === undefined ? undefined : lte(gstPayments.businessDate, on)));
  const filed = await tx.select({ snapshot: gstFilings.snapshot }).from(gstFilings).where(and(eq(gstFilings.return, 'gstr3b'), isNull(gstFilings.undoneAt)));
  const used = filed.map((f) => (f.snapshot as { settlement?: { cash: Heads } }).settlement?.cash ?? nil());
  const balance = nil();
  for (const h of HEADS) balance[h] = roundMoney(dec(paid?.[h] ?? '0').minus(used.reduce<Decimal>((s, u) => s.plus(dec(u[h])), dec('0'))));
  return balance;
}

/** Settles a 3B being marked filed: refuses a cash ledger short of what it uses, by head, then posts the entry. Answers
 * what the filing's snapshot keeps: the 3B as built, and its settlement's cash and interest and late fee. */
/** What 4(D)(1) may still reclaim in `month` (YYYY-MM), by head: the reversals of months whose 3B is filed, less every
 * reclaim of a filed month and the month's own reclaims so far (auditor-2 on #518). Credit never reversed is never
 * reclaimed, so ITC Reversed never goes below 0. */
export async function reclaimable(ctx: Ctx, month: string): Promise<Heads> {
  const tx = accountsTx(ctx);
  const filed = new Set((await tx.select({ month: gstFilings.month }).from(gstFilings)
    .where(and(eq(gstFilings.return, 'gstr3b'), isNull(gstFilings.undoneAt)))).map((r) => r.month));
  const rows = await tx.select().from(gstAdjustments);
  const left = nil();
  for (const h of HEADS) {
    left[h] = roundMoney(rows.reduce<Decimal>((s, a) => {
      if (a.month === `${month}-01`) return a.kind === 'reclaim' ? s.minus(dec(a[h])) : s;
      if (!filed.has(a.month)) return s;
      return a.kind === 'reversal' ? s.plus(dec(a[h])) : s.minus(dec(a[h]));
    }, dec('0')));
  }
  return left;
}

/** Refuses when `left` (reclaimable) is below 0 under a head. */
export function refuseOverReclaim(left: Heads): void {
  const over = HEADS.filter((h) => dec(left[h]).isNegative());
  if (over.length > 0) {
    throw new AppError('reclaim_exceeds_reversed', `4(D)(1) reclaims more ${over.map((h) => h.toUpperCase()).join(', ')} than filed months reversed and `
      + 'haven\u2019t reclaimed yet');
  }
}

export async function settle(ctx: Ctx, f: { id: string; month: string; filedOn: string; interest: Heads; lateFee: Heads }) {
  // The month's reclaims, judged again under the filed-month row this save holds FOR UPDATE.
  refuseOverReclaim(await reclaimable(ctx, f.month));
  const g = await gstr3bOf(ctx, { month: f.month });
  // Section 16(4) (ADR-010 §10): prior-year credit this 3B claims after its 30 November, unless 4(B)(2) reverses it.
  const barred = await timeBarredCredit(ctx, f.month, f.filedOn);
  const unreversed = HEADS.filter((h) => dec(barred[h]).gt(dec(g.t4.b2[h])));
  if (unreversed.length > 0) {
    throw new AppError('credit_time_barred', `This 3B claims ${unreversed.map((h) => `${h.toUpperCase()} ${barred[h]}`).join(', ')} of credit on invoices `
      + 'past section 16(4)\u2019s 30 November: reverse it as a 4(B)(2) adjustment first');
  }
  const cash = cashUsedBy(g.t61, f.interest, f.lateFee);
  const balance = await cashLedger(ctx, f.filedOn);
  const short = HEADS.filter((h) => dec(cash[h]).gt(dec(balance[h])));
  if (short.length > 0) {
    throw new AppError('cash_ledger_short', `The GST Cash Ledger holds less than this return pays in cash under ${short.map((h) => h.toUpperCase()).join(', ')}: `
      + 'record the payment first');
  }
  const lines = settlementLines(g, f.interest, f.lateFee);
  if (lines.length > 0) {
    await holdSeries(ctx, [JOURNAL_SERIES]);
    await postEntry(ctx, { kind: 'gst_settlement', businessDate: f.filedOn, source: { table: 'gst_filings', id: f.id }, lines });
  }
  return { gstr3b: g, settlement: { cash, interest: f.interest, lateFee: f.lateFee } };
}

/** Undoing a filed 3B reverses its settlement in the same save, dated `on` (ADR-010 §8): marking it filed again posts a new one. */
export async function unsettle(ctx: Ctx, filingId: string, on: string, reason: string): Promise<void> {
  const [entry] = await accountsTx(ctx).select({ id: journalEntries.id }).from(journalEntries)
    .where(and(eq(journalEntries.sourceTable, 'gst_filings'), eq(journalEntries.sourceId, filingId), eq(journalEntries.kind, 'gst_settlement'),
      isNull(journalEntries.reversesEntryId))).limit(1);
  if (entry === undefined) return;
  await holdSeries(ctx, [JOURNAL_SERIES]);
  await reverseEntry(ctx, { entryId: entry.id, businessDate: on, reason });
}
