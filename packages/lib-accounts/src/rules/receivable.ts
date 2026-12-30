// What a party owes, from its Debtors lines (RAD-111, the architect's ruling; ADR-007 §5). Pure, so it's tested on its
// own. `outstanding` is the net balance: debits less credits, so an advance, a credit, already lowers it, and a party
// in advance owes less than nothing. `oldestUnpaid` is the business date of the oldest bill credits haven't covered,
// the credits paying the oldest bills first (FIFO). A cancelled entry and its reversal leave the FIFO together: the
// reversal's credit undoes its own bill, never pays an older one (the auditor on #229). `oldestDue` is the earliest due
// date among the unpaid bills: a bill's date plus the party's credit days, or, for an opening invoice, Vyapar's own due
// date, its place among the bills being Vyapar's date too (RAD-166).
// shortcut: FIFO stands in for which bill each payment paid; M3-12's allocations (ADR-005 §7a) replace it.
import { addDays, dec, roundMoney, sum, type Money } from '@radcore/lib-common';

/** A Debtors line, with its entry and, for a reversal, the entry it reverses. */
export type DebtorsLine = Readonly<{ businessDate: string; debit: string; credit: string; entryId: string; reversesEntryId: string | null;
  /** An opening invoice's own dates, from Vyapar; `billDue` also an invoice's own due date (RAD-255). */
  billDate?: string; billDue?: string }>;
export type Receivable = { outstanding: Money; oldestUnpaid: string | null; oldestDue: string | null };

export function receivable(lines: readonly DebtorsLine[], creditDays = 0): Receivable {
  const reversed = new Set(lines.flatMap((l) => (l.reversesEntryId === null ? [] : [l.reversesEntryId])));
  const live = lines.filter((l) => l.reversesEntryId === null && !reversed.has(l.entryId));
  let left = sum(live.map((l) => l.credit));
  const bills = live.filter((l) => dec(l.debit).gt(0))
    .map((l) => ({ debit: l.debit, date: l.billDate ?? l.businessDate, due: l.billDue ?? addDays(l.businessDate, creditDays) }))
    .toSorted((a, b) => a.date.localeCompare(b.date) || a.due.localeCompare(b.due));
  const first = bills.findIndex((bill) => {
    if (left.lt(bill.debit)) return true;
    left = left.minus(bill.debit);
    return false;
  });
  const unpaid = first < 0 ? [] : bills.slice(first);
  return { outstanding: roundMoney(sum(lines.map((l) => l.debit)).minus(sum(lines.map((l) => l.credit)))),
    oldestUnpaid: unpaid[0]?.date ?? null, oldestDue: unpaid.map((b) => b.due).toSorted()[0] ?? null };
}
