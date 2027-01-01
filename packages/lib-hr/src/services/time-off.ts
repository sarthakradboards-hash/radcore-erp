// A person's own weekly off and leave days (D-090). Attendance, leave and payroll all ask `weeklyOffs`, so a day is the
// same kind of day to each.
import { employeeLeaveDays, employeeWeeklyOffs, hrTx, leaveTypes } from '@radcore/db/hr';
import { addDays, period } from '@radcore/lib-common';
import { AppError, today, type Ctx } from '@radcore/lib-platform';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { setLeaveDays, setWeeklyOff, timeOff } from '../contract-leave.ts';
import { weekdayOf, WEEKLY_OFF } from '../settings.ts';
import { employeeProfile, signInOf } from './hiring.ts';
import { refuseIfClosed } from './month-locks.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** Whether a day is this person's weekly off: their latest row on or before it, else the `company`'s day. */
export async function weeklyOffs(ctx: Ctx, company: string, employeeIds: readonly string[]): Promise<(employeeId: string, day: string) => boolean> {
  const rows = employeeIds.length === 0 ? [] : await hrTx(ctx).select().from(employeeWeeklyOffs)
    .where(inArray(employeeWeeklyOffs.employeeId, [...employeeIds])).orderBy(desc(employeeWeeklyOffs.fromDay));
  const own = Map.groupBy(rows, (r) => r.employeeId);
  return (employeeId, day) => {
    const row = own.get(employeeId)?.find((r) => r.fromDay <= day);
    return weekdayOf(day) === (row === undefined || row.weekday === 'company' ? company : row.weekday);
  };
}

/** Nobody sets their own: an absent day would become a paid off day. */
async function notOwn(ctx: Ctx, employeeId: string): Promise<void> {
  await employeeProfile(ctx, { id: employeeId });
  if (ctx.principal.kind === 'user' && ctx.principal.userId === await signInOf(ctx, employeeId)) throw new AppError('own_time_off', 'Someone else must change your own weekly off and leave days');
}

/** GET /hr/employees/:id/time-off. */
export async function timeOffOf(ctx: Ctx, { id }: In<typeof timeOff>): Promise<Out<typeof timeOff>> {
  await employeeProfile(ctx, { id });
  const tx = hrTx(ctx);
  const offs = await tx.select().from(employeeWeeklyOffs).where(eq(employeeWeeklyOffs.employeeId, id)).orderBy(desc(employeeWeeklyOffs.fromDay));
  const own = new Map((await tx.select().from(employeeLeaveDays).where(eq(employeeLeaveDays.employeeId, id))).map((r) => [r.typeId, r.days]));
  const types = await tx.select().from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(asc(leaveTypes.name), asc(leaveTypes.id));
  return { company: ctx.settings.get(WEEKLY_OFF), offs: offs.map((o) => ({ fromDay: o.fromDay, weekday: o.weekday as 'company' | null })),
    leave: types.map((t) => ({ typeId: t.id, name: t.name, daysAYear: t.daysAYear, own: own.get(t.id) ?? null })) };
}

/** POST /hr/employees/:id/weekly-off. Days with no mark are worked out when read, so no month from that day to now may be closed. */
export async function newWeeklyOff(ctx: Ctx, { id, fromDay, weekday }: In<typeof setWeeklyOff>): Promise<Out<typeof setWeeklyOff>> {
  await notOwn(ctx, id);
  const months = [fromDay];
  for (let d = addDays(period(fromDay).end, 1); d <= today(); d = addDays(period(d).end, 1)) months.push(d);
  await refuseIfClosed(ctx, months, id);
  await hrTx(ctx).insert(employeeWeeklyOffs).values({ employeeId: id, fromDay, weekday })
    .onConflictDoUpdate({ target: [employeeWeeklyOffs.employeeId, employeeWeeklyOffs.fromDay], set: { weekday } });
  return {};
}

/** POST /hr/employees/:id/leave-days: counts for later accruals; balances already given don't move. */
export async function ownLeaveDays(ctx: Ctx, { id, typeId, days }: In<typeof setLeaveDays>): Promise<Out<typeof setLeaveDays>> {
  await notOwn(ctx, id);
  const [type] = await hrTx(ctx).select({ id: leaveTypes.id }).from(leaveTypes).where(eq(leaveTypes.id, typeId));
  if (type === undefined) throw new AppError('not_found', 'There is no such leave type');
  await hrTx(ctx).insert(employeeLeaveDays).values({ employeeId: id, typeId, days })
    .onConflictDoUpdate({ target: [employeeLeaveDays.employeeId, employeeLeaveDays.typeId], set: { days } });
  return {};
}
