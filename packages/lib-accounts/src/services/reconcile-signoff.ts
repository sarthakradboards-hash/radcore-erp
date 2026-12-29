// The parallel month's reasons, a day marked reconciled and a week signed (M5-18, RAD-167; ADR-009 §14; the architect on
// RAD-167). Each locks its days first, by date, before reading a row: the compare job locks its day the same way.
import { accountsTx, journalEntries, reconciliationDays, reconciliationRuns } from '@radcore/db/accounts';
import { addDays, formatDate, type In, type Out } from '@radcore/lib-common';
import { AppError, found, principalId, today, wrongStatus, type Ctx } from '@radcore/lib-platform';
import { and, asc, between, count, eq, inArray, isNull, not } from 'drizzle-orm';
import type { giveReasonsContract, reconcileDayMarkContract, signWeekContract } from '../contract-reconciliation.ts';

/** Purchase and stock-value rows are hidden without cost:read, and nobody should explain or sign what they can't see. */
function needsCost(ctx: Ctx): void {
  if (!ctx.can('cost:read')) throw new AppError('cost_read_needed', 'You need cost-reading rights to explain, mark or sign a day');
}

async function lockDay(ctx: Ctx, date: string) {
  const d = reconciliationDays;
  return found(accountsTx(ctx).select().from(d).where(eq(d.businessDate, date)).for('update'), 'That day hasn’t been compared');
}

export async function giveReasons(ctx: Ctx, { date, rowIds, reason }: In<typeof giveReasonsContract>): Promise<Out<typeof giveReasonsContract>> {
  needsCost(ctx);
  const day = await lockDay(ctx, date);
  if (day.status !== 'compared' || day.signedAt !== null) throw wrongStatus('day', day.signedAt === null ? day.status : 'signed', 'explained');
  const t = reconciliationRuns;
  const done = await accountsTx(ctx).update(t).set({ reason })
    .where(and(eq(t.businessDate, date), inArray(t.id, rowIds), eq(t.needsReason, true))).returning({ id: t.id });
  if (done.length !== new Set(rowIds).size) {
    throw new AppError('rows_changed', 'The day’s differences changed, usually by comparing it again. Reload the day and give the reason again');
  }
  return {};
}

export async function markReconciled(ctx: Ctx, { date }: In<typeof reconcileDayMarkContract>): Promise<Out<typeof reconcileDayMarkContract>> {
  needsCost(ctx);
  const day = await lockDay(ctx, date);
  if (day.status !== 'compared' || day.reconciledAt !== null) {
    throw wrongStatus('day', day.reconciledAt === null ? day.status : 'already reconciled', 'marked reconciled');
  }
  const t = reconciliationRuns;
  const [open] = await accountsTx(ctx).select({ n: count() }).from(t)
    .where(and(eq(t.businessDate, date), eq(t.needsReason, true), isNull(t.reason)));
  if ((open?.n ?? 0) > 0) throw new AppError('reasons_missing', `Give a reason first: ${String(open?.n)} of the day’s differences have none`);
  await accountsTx(ctx).update(reconciliationDays).set({ reconciledAt: new Date(), reconciledBy: principalId(ctx.principal) })
    .where(eq(reconciliationDays.businessDate, date));
  return {};
}

export async function signWeek(ctx: Ctx, { weekStart }: In<typeof signWeekContract>): Promise<Out<typeof signWeekContract>> {
  needsCost(ctx);
  const end = addDays(weekStart, 6);
  if (end >= today()) throw new AppError('week_not_over', 'A week is signed once its Sunday is past');
  const tx = accountsTx(ctx);
  const d = reconciliationDays;
  const days = await tx.select({ date: d.businessDate, reconciledAt: d.reconciledAt, signedAt: d.signedAt }).from(d)
    .where(between(d.businessDate, weekStart, end)).orderBy(asc(d.businessDate)).for('update');
  // A day something was booked on needs its compare; an opening or a year's close is nothing Vyapar exports.
  const booked = await tx.select({ date: journalEntries.businessDate }).from(journalEntries)
    .where(and(between(journalEntries.businessDate, weekStart, end), not(inArray(journalEntries.kind, ['opening', 'year_close'])))).groupBy(journalEntries.businessDate);
  const compared = new Set(days.map((x) => x.date));
  const owed = [...days.filter((x) => x.reconciledAt === null).map((x) => x.date), ...booked.map((x) => x.date).filter((x) => !compared.has(x))].sort();
  if (owed.length > 0) throw new AppError('days_not_reconciled', `Compare and mark these days first: ${owed.map(formatDate).join(', ')}`);
  const signed = days.filter((x) => x.signedAt === null).map((x) => x.date);
  if (signed.length === 0) throw new AppError('nothing_to_sign', 'No day of that week is left to sign');
  await tx.update(d).set({ signedAt: new Date(), signedBy: principalId(ctx.principal) }).where(inArray(d.businessDate, signed));
  return { signed };
}
