// The sale checks' arithmetic (M3-07, RAD-111), apart from the database, so it's unit- and mutation-tested: whether a
// party is over its credit limit or has bills overdue (RC-061), whether a line is sold below its cost (RC-131), and
// how big its discount is. checks.ts reads the figures (the party's terms and balance, each item's cost, the role's
// discount limit) and asks these; every sale stage asks the same ones.
import { dec, type DecimalInput } from '@radcore/lib-common';

/** Why a sale needs someone else's approval. A line's issues name the line by its index. */
export type CheckIssue =
  | { code: 'over_limit' }
  | { code: 'overdue' }
  | { code: 'below_cost'; line: number }
  | { code: 'cost_unknown'; line: number }
  | { code: 'no_list_rate'; line: number }
  | { code: 'over_discount'; line: number };

/** A party's credit position for one sale: what it owes, its terms, and what this sale adds. */
export type CreditFigures = Readonly<{
  /** The most it may owe; null: none is set, so it has no credit and any amount owed is over, as at 0 (Sarthak). */
  limit: DecimalInput | null;
  /** What it owes now, before this sale: its net Debtors balance. */
  outstanding: DecimalInput;
  /** Goods delivered to it and not yet invoiced: owed all the same (the architect on RAD-111). */
  notInvoiced: DecimalInput;
  /** What this sale adds to what it owes: its unpaid part. */
  adds: DecimalInput;
  /** The earliest due date among its bills still unpaid, or null when it owes nothing. */
  oldestDue: string | null;
  /** The sale's business date. */
  on: string;
}>;

/** Whether the party ends over its limit after this sale (what it owes, what it has been delivered and not billed, and
 * this sale), and whether a bill of its is already past its days. */
export function creditResult(f: CreditFigures): { after: string; overLimit: boolean; overdue: boolean } {
  const after = dec(f.outstanding).plus(dec(f.notInvoiced)).plus(dec(f.adds));
  return {
    after: after.toFixed(2),
    overLimit: after.gt(dec(f.limit ?? '0')),
    overdue: f.oldestDue !== null && f.oldestDue.localeCompare(f.on) < 0,
  };
}

/** Whether a line sells below its cost. Both are per unit and before GST; a cost of null (none on hand, no purchase
 * price) can't be compared, so it's its own answer, never a pass. */
export function costResult(rate: DecimalInput, cost: DecimalInput | null): 'ok' | 'below_cost' | 'cost_unknown' {
  if (cost === null) return 'cost_unknown';
  return dec(rate).lt(dec(cost)) ? 'below_cost' : 'ok';
}

/** A line's discount off its list rate, in percent to 6 places, for display: 0 when there's no list rate or it isn't
 * below it. Whether it's too much is overDiscount's, on the exact figures. */
export function discountPercent(listRate: DecimalInput | null, rate: DecimalInput): string {
  if (listRate === null || dec(listRate).lte(0) || dec(rate).gte(dec(listRate))) return '0.000000';
  return dec(listRate).minus(dec(rate)).div(dec(listRate)).times(100).toDecimalPlaces(6).toFixed(6);
}

/** Whether a line's rate is further below its list rate than the person's limit allows: below list × (1 − limit/100),
 * worked exactly, never through the rounded percent (the architect on RAD-111). No list rate, no discount to judge.
 * Less than a paisa under the list rate is the list rate (Sarthak on RAD-277): a price with GST rarely comes out to whole
 * paise before it. */
export function overDiscount(listRate: DecimalInput | null, rate: DecimalInput, allowedPercent: DecimalInput): boolean {
  if (listRate === null || dec(listRate).minus(dec(rate)).lt(dec('0.01'))) return false;
  return dec(rate).lt(dec(listRate).times(dec('100').minus(dec(allowedPercent))).div('100'));
}

/** Whether a priced line has no list rate to judge its discount by (the architect's #256): an item off its list, or no
 * list at all. Strict but still sellable: it needs approval, as cost_unknown does. A line with no price set isn't
 * judged at all. */
export const noListRate = (rate: DecimalInput | null, listRate: DecimalInput | null): boolean => rate !== null && listRate === null;

/** Every issue of a sale, in order: the credit ones first, then each line's. */
export function issuesOf(credit: { overLimit: boolean; overdue: boolean },
  lines: readonly { cost: 'ok' | 'below_cost' | 'cost_unknown'; noListRate: boolean; overDiscount: boolean }[]): CheckIssue[] {
  return [
    ...(credit.overLimit ? [{ code: 'over_limit' } as const] : []),
    ...(credit.overdue ? [{ code: 'overdue' } as const] : []),
    ...lines.flatMap((l, line): CheckIssue[] => [
      ...(l.cost === 'ok' ? [] : [{ code: l.cost, line }]),
      ...(l.noListRate ? [{ code: 'no_list_rate' as const, line }] : []),
      ...(l.overDiscount ? [{ code: 'over_discount' as const, line }] : []),
    ]),
  ];
}
