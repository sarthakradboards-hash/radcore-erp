// Receivables and payables ageing (M5-14, RAD-160; ADR-009 §13; ADR-005 §7a; RC-176): a page of parties by name with
// their Debtors or Creditors balance, their open bills (v_open_bills) by days past due, and what isn't on a bill. Every
// figure is an aggregate in the database: one grouped read of the page's balances, one of its parties' open bills by
// due date, and the side's the same way, so no page reads a whole ledger and the view is read twice, not once a bucket.
import { accounts, accountsTx, after, journalLines, parties } from '@radcore/db/accounts';
import { vOpenBills } from '@radcore/db/views';
import { addDays, dec, idString, indiaDate, roundMoney, type Decimal, type In, type Out } from '@radcore/lib-common';
import { AppError, cursorOf, pageRows, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, inArray, isNotNull, ne, or, sum } from 'drizzle-orm';
import { z } from 'zod';
import type { ageingContract } from '../contract-reports.ts';

const CURSOR = z.object({ name: z.string().max(400), id: idString() });
const BUCKETS = ['notDue', 'days1to30', 'days31to60', 'days61to90', 'over90'] as const;
type Bucket = (typeof BUCKETS)[number];

/** Which bucket a due date falls in as at `on`: not yet due, then 1 to 30, 31 to 60, 61 to 90 and over 90 days past due. */
export function bucketOf(dueOn: string, on: string): Bucket {
  if (dueOn >= on) return 'notDue';
  if (dueOn >= addDays(on, -30)) return 'days1to30';
  if (dueOn >= addDays(on, -60)) return 'days31to60';
  if (dueOn >= addDays(on, -90)) return 'days61to90';
  return 'over90';
}

type Sums = Record<Bucket, Decimal>;
const empty = (): Sums => ({ notDue: dec('0'), days1to30: dec('0'), days31to60: dec('0'), days61to90: dec('0'), over90: dec('0') });

/** A receivable is what the party owes (debits less credits on Debtors); a payable what's owed to them (on Creditors). */
const netOf = (side: 'receivable' | 'payable', debit: string | null, credit: string | null): Decimal =>
  (side === 'receivable' ? dec(debit ?? '0').minus(dec(credit ?? '0')) : dec(credit ?? '0').minus(dec(debit ?? '0')));
const controlOf = (side: 'receivable' | 'payable') =>
  and(eq(accounts.systemKey, side === 'receivable' ? 'debtors' : 'creditors'), isNotNull(journalLines.partyId));

/** Each party's balance on the side's control account, for these parties or all: the ageing's and To pay's one read. */
export async function balancesByParty(ctx: Ctx, side: 'receivable' | 'payable', ids?: readonly string[]): Promise<Map<string, Decimal>> {
  const rows = await accountsTx(ctx).select({ partyId: journalLines.partyId, debit: sum(journalLines.debit), credit: sum(journalLines.credit) })
    .from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(controlOf(side), ids === undefined ? undefined : inArray(journalLines.partyId, [...ids]))).groupBy(journalLines.partyId);
  return new Map(rows.map((r) => [r.partyId ?? '', netOf(side, r.debit, r.credit)]));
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
  const key = cursorOf(CURSOR, cursor);
  const control = controlOf(side);
  const ofSide = eq(vOpenBills.side, side);

  // The parties with a balance or an open bill (auditor-2 on #491): an overdue bill offset by a receipt on no bill nets
  // to nothing, yet it's one the accountant wants to see, and listing it is what makes the rows add up to the totals.
  const balanced = tx.select({ id: journalLines.partyId }).from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(control).groupBy(journalLines.partyId).having(ne(sum(journalLines.debit), sum(journalLines.credit)));
  const billed = tx.select({ id: vOpenBills.partyId }).from(vOpenBills).where(ofSide);
  const rows = await tx.select({ id: parties.id, name: parties.name }).from(parties)
    .where(and(or(inArray(parties.id, balanced), inArray(parties.id, billed)), after([parties.name, parties.id], key && [key.name, key.id], 'asc')))
    .orderBy(asc(parties.name), asc(parties.id)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (p) => ({ name: p.name, id: p.id }));
  const ids = page.map((p) => p.id);

  const balances = ids.length === 0 ? new Map<string, Decimal>() : await balancesByParty(ctx, side, ids);
  // The page's open bills by party and due date, then the side's by due date: two reads of the view, each due date
  // bucketed here.
  const byParty = new Map<string, Sums>();
  for (const r of ids.length === 0 ? [] : await tx.select({ partyId: vOpenBills.partyId, due: vOpenBills.dueDate, open: sum(vOpenBills.open) })
    .from(vOpenBills).where(and(ofSide, inArray(vOpenBills.partyId, ids))).groupBy(vOpenBills.partyId, vOpenBills.dueDate)) {
    const s = byParty.get(r.partyId ?? '') ?? empty();
    const b = bucketOf(r.due ?? on, on);
    byParty.set(r.partyId ?? '', { ...s, [b]: s[b].plus(dec(r.open ?? '0')) });
  }
  const totals = empty();
  for (const r of await tx.select({ due: vOpenBills.dueDate, open: sum(vOpenBills.open) }).from(vOpenBills).where(ofSide).groupBy(vOpenBills.dueDate)) {
    const b = bucketOf(r.due ?? on, on);
    totals[b] = totals[b].plus(dec(r.open ?? '0'));
  }
  const [whole] = await tx.select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).where(control);

  const agedOf = (balance: Decimal, s: Sums) => {
    const onBills = BUCKETS.reduce((t, b) => t.plus(s[b]), dec('0'));
    return { balance: roundMoney(balance), notDue: roundMoney(s.notDue), days1to30: roundMoney(s.days1to30), days31to60: roundMoney(s.days31to60),
      days61to90: roundMoney(s.days61to90), over90: roundMoney(s.over90), notOnABill: roundMoney(balance.minus(onBills)) };
  };
  return {
    on,
    items: page.map((p) => ({ partyId: p.id, name: p.name, ...agedOf(balances.get(p.id) ?? dec('0'), byParty.get(p.id) ?? empty()) })),
    next,
    totals: agedOf(netOf(side, whole?.debit ?? null, whole?.credit ?? null), totals),
  };
}
