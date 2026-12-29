// What a party owes (RAD-111, the architect's ruling): lib-accounts' read for the sales credit checks (lib-sales'
// checkSale). From the party's Debtors lines as at `on`, every kind of posting (bills, receipts, advances, credit
// notes): the net balance, the oldest bill its credits haven't paid, oldest first (FIFO, until M3-12), and the earliest
// due date among the unpaid ones. An opening invoice keeps Vyapar's date and due date (RAD-166).
// Worked out in the database, so a long history costs a few sums and the unpaid bills, never every line (M3-33,
// RAD-148): rules/receivable.ts is the same rule over lines, and tools/receivables.test.ts holds the two equal.
import { accountsTx, journalEntries, journalLines } from '@radcore/db/accounts';
import { vOpeningDocuments, vSalesDocumentRefs } from '@radcore/db/views';
import { addDays, dec, roundMoney } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { and, desc, eq, exists, gt, isNull, lte, ne, not, sum } from 'drizzle-orm';
import type { Receivable } from '../rules/receivable.ts';
import { systemAccountId } from './payments.ts';

// How many unpaid bills each read takes, newest first, while looking for the oldest one.
const PAGE = 200;

/** The party's net Debtors balance as at `on`, the date of its oldest unpaid bill (FIFO, until M3-12), and the earliest
 * due date among the unpaid ones, its bills being due `creditDays` after their date, or on their own due date (RAD-255). */
export async function partyReceivable(ctx: Ctx, partyId: string, on: string, creditDays: number): Promise<Receivable> {
  const tx = accountsTx(ctx);
  // By the account's id, not a join on its key: the planner then knows how many lines it holds (RAD-166).
  const debtors = and(eq(journalLines.accountId, await systemAccountId(ctx, 'debtors')), eq(journalLines.partyId, partyId), lte(journalLines.businessDate, on));
  const [all] = await tx.select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .where(debtors);
  const outstanding = roundMoney(dec(all?.debit ?? '0').minus(dec(all?.credit ?? '0')));
  // A cancelled bill and its reversal leave the FIFO together: a line counts in it when its entry reverses nothing and
  // nothing dated by `on` reverses it (a reversal carries the same Debtors line back, on its own date).
  const reversed = tx.select({ id: journalEntries.id }).from(journalEntries)
    .where(and(eq(journalEntries.reversesEntryId, journalLines.entryId), lte(journalEntries.businessDate, on)));
  const live = and(debtors, isNull(journalEntries.reversesEntryId), not(exists(reversed)));
  const liveLines = () => tx.select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId));
  const [counted] = await liveLines().where(live);
  // What the credits leave unpaid of the bills. Paid oldest first, the unpaid ones are the newest: the oldest unpaid
  // bill is the one where the bills after it, summed back from the newest, stop covering what's unpaid.
  const unpaid = dec(counted?.debit ?? '0').minus(dec(counted?.credit ?? '0'));
  if (unpaid.lte(0)) return { outstanding, oldestUnpaid: null, oldestDue: null };
  // Opening invoices take their place by Vyapar's date, not their entries' one date: read apart (Vyapar's unpaid ones,
  // a short list) and merged into the walk.
  const opening = await tx.select({ date: vOpeningDocuments.documentDate, due: vOpeningDocuments.dueDate, debit: journalLines.debit })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(vOpeningDocuments, and(eq(vOpeningDocuments.documentTable, journalEntries.sourceTable),
      eq(vOpeningDocuments.documentId, journalEntries.sourceId)))
    .where(and(live, gt(journalLines.debit, '0')))
    .orderBy(desc(vOpeningDocuments.documentDate), desc(vOpeningDocuments.dueDate), desc(journalLines.id));
  let newer = dec('0');
  let next = 0;
  let oldestDue: string | null = null;
  /** Counts one unpaid bill, newest first: the answer once these cover what's unpaid, else null. */
  const count = (date: string, due: string, debit: string): Receivable | null => {
    newer = newer.plus(dec(debit));
    if (oldestDue === null || due.localeCompare(oldestDue) < 0) oldestDue = due;
    return newer.gte(unpaid) ? { outstanding, oldestUnpaid: date, oldestDue } : null;
  };
  /** The opening invoices newer than `date`, or all that are left. */
  const openingAfter = (date: string): Receivable | null => {
    for (let o = opening[next]; o !== undefined && (o.date ?? '') > date; o = opening[++next]) {
      const done = count(o.date ?? '', o.due ?? '', o.debit);
      if (done !== null) return done;
    }
    return null;
  };
  for (let offset = 0; ; offset += PAGE) {
    const bills = await tx.select({ businessDate: journalLines.businessDate, debit: journalLines.debit, due: vSalesDocumentRefs.dueDate }).from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .leftJoin(vSalesDocumentRefs, and(eq(vSalesDocumentRefs.documentTable, journalEntries.sourceTable), eq(vSalesDocumentRefs.documentId, journalEntries.sourceId)))
      .where(and(live, gt(journalLines.debit, '0'), ne(journalEntries.sourceTable, 'opening_invoices')))
      .orderBy(desc(journalLines.businessDate), desc(journalLines.postedAt), desc(journalLines.id)).limit(PAGE).offset(offset);
    for (const bill of bills) {
      const done = openingAfter(bill.businessDate) ?? count(bill.businessDate, bill.due ?? addDays(bill.businessDate, creditDays), bill.debit);
      if (done !== null) return done;
    }
    if (bills.length < PAGE) break;
  }
  const done = openingAfter('');
  if (done !== null) return done;
  // The bills sum to more than is unpaid (credits are never negative), so a bill above always answers (the auditor on
  // #342): running out means the sums and the bills disagree.
  throw new Error(`party ${partyId}: its unpaid ${unpaid.toFixed(2)} is more than its bills`);
}
