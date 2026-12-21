// A month payroll has approved or paid is closed to attendance and leave (ADR-014 §4, `month_closed`). A leaver's final settlement
// closes the month for that person alone (RAD-219): everyone else's days in it stay open.
import { hrTx, monthLocks } from '@radcore/db/hr';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';

/** payroll approves or reopens a month (or, with `employeeId`, one leaver's final): the days in it stop or start changing. */
export async function setMonthClosed(ctx: Ctx, month: string, closed: boolean, employeeId?: string): Promise<void> {
  const tx = hrTx(ctx).insert(monthLocks).values({ month, closed, employeeId: employeeId ?? null });
  if (employeeId === undefined) await tx.onConflictDoUpdate({ target: monthLocks.month, targetWhere: isNull(monthLocks.employeeId), set: { closed } });
  else await tx.onConflictDoUpdate({ target: [monthLocks.month, monthLocks.employeeId], targetWhere: isNotNull(monthLocks.employeeId), set: { closed } });
}

/** Refuses a change to a day in a closed month: the whole month's lock, or this person's own. */
export async function refuseIfClosed(ctx: Ctx, days: readonly string[], employeeId?: string): Promise<void> {
  const months = [...new Set(days.map((d) => d.slice(0, 7)))];
  for (const month of months) {
    // The row first, so the very first close of a month has something to lock (a concurrent approval's insert is waited for).
    await hrTx(ctx).insert(monthLocks).values({ month, closed: false }).onConflictDoNothing();
    const [lock] = await hrTx(ctx).select({ closed: monthLocks.closed }).from(monthLocks).where(and(eq(monthLocks.month, month), isNull(monthLocks.employeeId))).for('share'); // waits for an approval closing the month
    if (lock?.closed === true) throw new AppError('month_closed', `Payroll has closed ${month}: reopen the month first`);
    if (employeeId === undefined) continue;
    await hrTx(ctx).insert(monthLocks).values({ month, closed: false, employeeId }).onConflictDoNothing();
    const [own] = await hrTx(ctx).select({ closed: monthLocks.closed }).from(monthLocks).where(and(eq(monthLocks.month, month), eq(monthLocks.employeeId, employeeId))).for('share');
    if (own?.closed === true) throw new AppError('month_closed', `Payroll has closed ${month} for this person: reopen their final settlement first`);
  }
}
