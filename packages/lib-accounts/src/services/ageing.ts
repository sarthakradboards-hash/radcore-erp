// Receivables and payables ageing (M5-14, RAD-160; ADR-009 §13; ADR-005 §7a; RC-176): a page of parties by name with
// their Debtors or Creditors balance, their open bills (v_open_bills) by days past due, and what isn't on a bill. Every
// figure is an aggregate in the database: one grouped read of the page's balances, one of their open bills a bucket,
// and the side's totals the same way, so no page reads a whole ledger.
import { accounts, accountsTx, after, journalLines, parties } from '@radcore/db/accounts';
import { vOpenBills } from '@radcore/db/views';
import { addDays, dec, idString, indiaDate, roundMoney, type Decimal } from '@radcore/lib-common';
import { AppError, decodeCursor, encodeCursor, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, gte, inArray, isNotNull, lt, ne, sum, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { ageingContract } from '../contract-reports.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

const CURSOR = z.object({ name: z.string().max(400), id: idString() });
const BUCKETS = ['notDue', 'days1to30', 'days31to60', 'days61to90', 'over90'] as const;
type Bucket = (typeof BUCKETS)[number];

/** Each bucket's due dates as at `on`: not yet due, then 1 to 30, 31 to 60, 61 to 90 and over 90 days past due. */
function dueIn(on: string): Record<Bucket, SQL | undefined> {
  const due = vOpenBills.dueDate;
  const daysBack = (n: number) => addDays(on, -n);
  return {
    notDue: gte(due, on),
    days1to30: and(lt(due, on), gte(due, daysBack(30))),
    days31to60: and(lt(due, daysBack(30)), gte(due, daysBack(60))),
    days61to90: and(lt(due, daysBack(60)), gte(due, daysBack(90))),
    over90: lt(due, daysBack(90)),
  };
}

/** GET /reports/ageing. */
export async function ageing(ctx: Ctx, { filter: { side, on: asked }, after: cursor, limit }: In<typeof ageingContract>): Promise<Out<typeof ageingContract>> {
  const tx = accountsTx(ctx);
  const today = indiaDate(new Date());
  // Each bill's open amount is what's open now (v_document_paid isn't dated), so a past day would age today's amounts
  // by that day's dates (auditor-2 on #491). A later day only looks ahead. shortcut: a true as-at needs allocations as
  // at the day; build it when someone asks for a past ageing.
  if (asked !== undefined && asked < today) throw new AppError('ageing_in_past', 'The ageing is counted from today or a later day');
  const on = asked ?? today;
  const key = cursor === undefined ? undefined : decodeCursor(CURSOR, cursor);
  const control = and(eq(accounts.systemKey, side === 'receivable' ? 'debtors' : 'creditors'), isNotNull(journalLines.partyId));
  // A receivable is what the party owes (debits less credits on Debtors); a payable what's owed to them (on Creditors).
  const owed = (debit: string | null, credit: string | null): Decimal =>
    (side === 'receivable' ? dec(debit ?? '0').minus(dec(credit ?? '0')) : dec(credit ?? '0').minus(dec(debit ?? '0')));

  const rows = await tx.select({ id: parties.id, name: parties.name, debit: sum(journalLines.debit), credit: sum(journalLines.credit) })
    .from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId)).innerJoin(parties, eq(parties.id, journalLines.partyId))
    .where(and(control, after([parties.name, parties.id], key && [key.name, key.id], 'asc')))
    .groupBy(parties.id).having(ne(sum(journalLines.debit), sum(journalLines.credit)))
    .orderBy(asc(parties.name), asc(parties.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const ids = page.map((p) => p.id);
  const buckets = dueIn(on);
  const ofSide = eq(vOpenBills.side, side);

  // The page's open bills a bucket at a time, by party; and the side's, whole.
  const byParty = new Map<string, Map<Bucket, string>>();
  const totals = new Map<Bucket, Decimal>();
  for (const b of BUCKETS) {
    const shown = ids.length === 0 ? [] : await tx.select({ partyId: vOpenBills.partyId, open: sum(vOpenBills.open) }).from(vOpenBills)
      .where(and(ofSide, buckets[b], inArray(vOpenBills.partyId, ids))).groupBy(vOpenBills.partyId);
    for (const r of shown) byParty.set(r.partyId ?? '', (byParty.get(r.partyId ?? '') ?? new Map<Bucket, string>()).set(b, r.open ?? '0'));
    const [all] = await tx.select({ open: sum(vOpenBills.open) }).from(vOpenBills).where(and(ofSide, buckets[b]));
    totals.set(b, dec(all?.open ?? '0'));
  }
  const [whole] = await tx.select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).where(control);

  const agedOf = (balance: Decimal, open: (b: Bucket) => Decimal) => {
    const onBills = BUCKETS.reduce((s, b) => s.plus(open(b)), dec('0'));
    return { balance: roundMoney(balance), notDue: roundMoney(open('notDue')), days1to30: roundMoney(open('days1to30')),
      days31to60: roundMoney(open('days31to60')), days61to90: roundMoney(open('days61to90')), over90: roundMoney(open('over90')),
      notOnABill: roundMoney(balance.minus(onBills)) };
  };
  const last = page.at(-1);
  return {
    on,
    items: page.map((p) => ({ partyId: p.id, name: p.name,
      ...agedOf(owed(p.debit, p.credit), (b) => dec(byParty.get(p.id)?.get(b) ?? '0')) })),
    next: rows.length > limit && last ? encodeCursor({ name: last.name, id: last.id }) : null,
    totals: agedOf(owed(whole?.debit ?? null, whole?.credit ?? null), (b) => totals.get(b) ?? dec('0')),
  };
}
