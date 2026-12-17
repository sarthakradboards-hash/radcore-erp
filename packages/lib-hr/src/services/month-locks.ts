// A month payroll has approved or paid is closed to attendance and leave (ADR-014 §4, `month_closed`).
import { hrTx, monthLocks } from '@radcore/db/hr';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';

/** payroll approves or reopens a month: the days in it stop or start changing. */
export async function setMonthClosed(ctx: Ctx, month: string, closed: boolean): Promise<void> {
  await hrTx(ctx).insert(monthLocks).values({ month, closed }).onConflictDoUpdate({ target: monthLocks.month, set: { closed } });
}

/** Refuses a change to a day in a closed month. */
export async function refuseIfClosed(ctx: Ctx, days: readonly string[]): Promise<void> {
  const months = [...new Set(days.map((d) => d.slice(0, 7)))];
  for (const month of months) {
    // The row first, so the very first close of a month has something to lock (a concurrent approval's insert is waited for).
    await hrTx(ctx).insert(monthLocks).values({ month, closed: false }).onConflictDoNothing();
    const [lock] = await hrTx(ctx).select({ closed: monthLocks.closed }).from(monthLocks).where(eq(monthLocks.month, month)).for('share'); // waits for an approval closing the month
    if (lock?.closed === true) throw new AppError('month_closed', `Payroll has closed ${month}: reopen the month first`);
  }
}
