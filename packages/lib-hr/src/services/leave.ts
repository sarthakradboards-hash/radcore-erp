// Leave (ADR-014 §5, RAD-215): types, balances as a ledger, asks and their decision, and the monthly accrual. Days are
// held as halves. shortcut: no encashment at exit (H5) and no carry rows: the year-end lapse takes what's over the cap.
import { attendanceDays, employeeLeaveDays, employees, hrTx, leaveLedger, leaveRequests, leaveTypes } from '@radcore/db/hr';
import { addDays, period } from '@radcore/lib-common';
import { AppError, today, type Ctx, type JobContract } from '@radcore/lib-platform';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sum } from 'drizzle-orm';
import { z } from 'zod';
import type { addLeaveType, askLeave, decideLeave, listLeaveTypes, myLeave, updateLeaveType, waitingLeave } from '../contract-leave.ts';
import { LEAVE_OVER_BALANCE, WEEKLY_OFF } from '../settings.ts';
import { holidaySet, mine } from './attendance.ts';
import { refuseIfClosed } from './month-locks.ts';
import { weeklyOffs } from './time-off.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
const taken = () => new AppError('name_taken', 'A leave type has that name already');

/** GET /hr/leave-types. */
export async function typeList(ctx: Ctx): Promise<Out<typeof listLeaveTypes>> {
  return { items: await hrTx(ctx).select().from(leaveTypes).orderBy(asc(leaveTypes.name), asc(leaveTypes.id)).limit(200)
    .then((rows) => rows.map(({ id, name, paid, daysAYear, accrual, carryCap, encashed, active }) => ({ id, name, paid, daysAYear, accrual: accrual as 'monthly', carryCap, encashed, active }))) };
}
/** POST /hr/leave-types. */
export async function newType(ctx: Ctx, f: In<typeof addLeaveType>): Promise<Out<typeof addLeaveType>> {
  const [row] = await hrTx(ctx).insert(leaveTypes).values(f).onConflictDoNothing().returning({ id: leaveTypes.id });
  if (row === undefined) throw taken();
  return { id: row.id };
}
/** PATCH /hr/leave-types/:id. */
export async function changeType(ctx: Ctx, { id, ...f }: In<typeof updateLeaveType>): Promise<Out<typeof updateLeaveType>> {
  try {
    const done = await hrTx(ctx).update(leaveTypes).set(f).where(eq(leaveTypes.id, id)).returning({ id: leaveTypes.id });
    if (done.length === 0) throw new AppError('not_found', 'There is no such leave type');
  } catch (e) {
    if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw taken();
    throw e;
  }
  return {};
}

/** The balance in halves, through `through` if given (a year's end: the next year's leave isn't this year's to lapse). */
async function balanceOf(ctx: Ctx, employeeId: string, typeId: string, through?: string): Promise<number> {
  const [r] = await hrTx(ctx).select({ n: sum(leaveLedger.halves) }).from(leaveLedger)
    .where(and(eq(leaveLedger.employeeId, employeeId), eq(leaveLedger.typeId, typeId), through === undefined ? undefined : lte(leaveLedger.day, through)));
  return Number(r?.n ?? 0);
}

/** What a leaver is paid out for (ADR-014 §10, RAD-219): the balance, in halves, of each leave type that is encashed, at the end of their last day. */
export async function encashableHalves(ctx: Ctx, employeeId: string, through: string): Promise<number> {
  const types = await hrTx(ctx).select({ id: leaveTypes.id }).from(leaveTypes).where(eq(leaveTypes.encashed, true));
  const held = await Promise.all(types.map((t) => balanceOf(ctx, employeeId, t.id, through)));
  return held.filter((h) => h > 0).reduce((n, h) => n + h, 0);
}

/** The working days from `from` to `to`: not the weekly off, not a holiday. */
async function workingDays(ctx: Ctx, employeeId: string, from: string, to: string): Promise<string[]> {
  const hol = await holidaySet(ctx, from, to);
  const isOff = await weeklyOffs(ctx, ctx.settings.get(WEEKLY_OFF), [employeeId]);
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!hol.has(d) && !isOff(employeeId, d)) out.push(d);
  return out;
}

/** GET /me/leave. */
export async function leaveNow(ctx: Ctx): Promise<Out<typeof myLeave>> {
  const me = await mine(ctx);
  if (me === undefined) return { linked: false, manages: false, onHand: [], requests: [] };
  const tx = hrTx(ctx);
  const [report] = await tx.select({ id: employees.id }).from(employees).where(eq(employees.managerId, me.id)).limit(1);
  const types = await tx.select({ id: leaveTypes.id, name: leaveTypes.name }).from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(asc(leaveTypes.name));
  const sums = new Map((await tx.select({ typeId: leaveLedger.typeId, n: sum(leaveLedger.halves) }).from(leaveLedger).where(eq(leaveLedger.employeeId, me.id)).groupBy(leaveLedger.typeId))
    .map((r) => [r.typeId, Number(r.n ?? 0)]));
  const rows = await tx.select({ r: leaveRequests, type: leaveTypes.name }).from(leaveRequests).innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.typeId))
    .where(eq(leaveRequests.employeeId, me.id)).orderBy(desc(leaveRequests.fromDay), desc(leaveRequests.id)).limit(100);
  return { linked: true, manages: report !== undefined, onHand: types.map((t) => ({ typeId: t.id, name: t.name, halves: sums.get(t.id) ?? 0 })),
    requests: rows.map(({ r, type }) => ({ id: r.id, type, fromDay: r.fromDay, toDay: r.toDay, half: r.half, halves: r.halves, status: r.status as 'pending', note: r.note, reason: r.reason })) };
}

/** POST /me/leave: the balance is checked now (and again at the decision). */
export async function ask(ctx: Ctx, f: In<typeof askLeave>): Promise<Out<typeof askLeave>> {
  const me = await mine(ctx);
  if (me === undefined) throw new AppError('not_an_employee', 'You have no employee record, so you can’t ask for leave');
  const tx = hrTx(ctx);
  // The employee's row is locked, so two asks of one person take turns (the overlap check can't be raced).
  await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, me.id)).for('no key update');
  const [type] = await tx.select().from(leaveTypes).where(and(eq(leaveTypes.id, f.typeId), eq(leaveTypes.active, true)));
  if (type === undefined) throw new AppError('not_found', 'There is no such leave type');
  const dayCount = (await workingDays(ctx, me.id, f.fromDay, f.toDay)).length;
  if (dayCount === 0) throw new AppError('no_working_days', 'Those days are weekly offs or holidays: there is nothing to take');
  const halves = f.half ? 1 : dayCount * 2;
  const clash = await tx.select({ id: leaveRequests.id }).from(leaveRequests).where(and(eq(leaveRequests.employeeId, me.id),
    inArray(leaveRequests.status, ['pending', 'approved']), lte(leaveRequests.fromDay, f.toDay), gte(leaveRequests.toDay, f.fromDay))).limit(1);
  if (clash.length > 0) throw new AppError('leave_overlaps', 'You have asked for leave on some of those days already');
  if (type.paid && ctx.settings.get(LEAVE_OVER_BALANCE) === 'refuse' && halves > await balanceOf(ctx, me.id, type.id)) {
    throw new AppError('leave_short', 'That is more than your balance');
  }
  const [row] = await tx.insert(leaveRequests).values({ employeeId: me.id, typeId: type.id, fromDay: f.fromDay, toDay: f.toDay, half: f.half, halves, note: f.note ?? null })
    .returning({ id: leaveRequests.id });
  return { id: row?.id ?? '' };
}

/** GET /hr/leave: whom the caller may decide for: everyone with leave:approve, else the people who report to them. */
export async function waiting(ctx: Ctx): Promise<Out<typeof waitingLeave>> {
  const me = await mine(ctx);
  const rows = await hrTx(ctx).select({ r: leaveRequests, type: leaveTypes.name, who: employees.name, boss: employees.managerId }).from(leaveRequests)
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.typeId)).innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
    .where(eq(leaveRequests.status, 'pending')).orderBy(asc(leaveRequests.fromDay), asc(leaveRequests.id)).limit(500);
  const all = ctx.can('leave:approve');
  const items = [];
  for (const { r, type, who } of rows.filter((x) => (all || (me !== undefined && x.boss === me.id)) && x.r.employeeId !== me?.id)) {
    // The days as approving would count them today, which a holiday or a weekly off may have moved since the ask.
    const halves = r.half ? 1 : (await workingDays(ctx, r.employeeId, r.fromDay, r.toDay)).length * 2;
    items.push({ id: r.id, employee: who, type, fromDay: r.fromDay, toDay: r.toDay, half: r.half, halves, note: r.note });
  }
  return { items };
}

/** POST /hr/leave/:id/decision. Approving writes the days taken and the `leave` rows of the register in one save. */
export async function decide(ctx: Ctx, { id, decision, reason }: In<typeof decideLeave>): Promise<Out<typeof decideLeave>> {
  const tx = hrTx(ctx);
  const [req] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, id)).for('update');
  if (req === undefined) throw new AppError('not_found', 'There is no such request');
  const [e] = await tx.select({ boss: employees.managerId }).from(employees).where(eq(employees.id, req.employeeId)).for('no key update');
  const me = await mine(ctx);
  // Who may decide is judged before anything else is said about the request (no probing).
  if (!(ctx.can('leave:approve') || (me !== undefined && e?.boss === me.id))) throw new AppError('not_your_team', 'Only HR or their manager can decide this leave');
  if (me?.id === req.employeeId) throw new AppError('own_request', 'You can’t decide your own leave');
  if (req.status !== 'pending') throw new AppError('not_pending', 'This request has been decided already');
  if (decision === 'reject') {
    await tx.update(leaveRequests).set({ status: 'rejected', reason: reason ?? null }).where(eq(leaveRequests.id, id));
    return {};
  }
  const [type] = await tx.select().from(leaveTypes).where(eq(leaveTypes.id, req.typeId));
  // Counted again from the days as they are now: a holiday or a weekly off may have moved since the ask.
  const days = await workingDays(ctx, req.employeeId, req.fromDay, req.toDay);
  if (days.length === 0) throw new AppError('no_working_days', 'Those days are now weekly offs or holidays: reject the request');
  const halves = req.half ? 1 : days.length * 2;
  const held = await balanceOf(ctx, req.employeeId, req.typeId);
  let unpaid = type?.paid === false ? halves : 0;
  if (type?.paid && halves > held) {
    if (ctx.settings.get(LEAVE_OVER_BALANCE) === 'refuse') throw new AppError('leave_short', 'That is more than their balance now');
    unpaid = halves - Math.max(held, 0);
  }
  await refuseIfClosed(ctx, days, req.employeeId);
  // A day already marked (a clock-in, HR's mark) is never overwritten without a correction: correct it first (RAD-216).
  const marked = await tx.select({ status: attendanceDays.status }).from(attendanceDays)
    .where(and(eq(attendanceDays.employeeId, req.employeeId), inArray(attendanceDays.day, days)));
  // Half a day of leave may sit beside a worked half (a clock-in, or HR's present or half day); nothing else is overwritten.
  if (marked.some((m) => (req.half ? !['absent', 'present', 'half_day'].includes(m.status) : m.status !== 'absent'))) throw new AppError('day_marked', 'Some of those days are already marked in the register: correct them first');
  // Only the paid halves are debited: the unpaid ones are recorded on the request for payroll, never lost twice.
  let left = halves - unpaid;
  const rows = [];
  const unpaidOn = new Map<string, number>();
  for (const day of days) {
    const whole = req.half ? 1 : 2;
    const take = Math.min(left, whole);
    if (take > 0) rows.push({ employeeId: req.employeeId, typeId: req.typeId, day, halves: -take, why: 'taken' });
    // Frozen on the day: payroll reads the unpaid halves from the register, not from a request it would recount.
    unpaidOn.set(day, whole - take);
    left -= take;
  }
  if (rows.length > 0) await tx.insert(leaveLedger).values(rows);
  for (const day of days) {
    const unpaidHalves = unpaidOn.get(day) ?? 0;
    if (req.half) {
      // The day's status belongs to the worked half: what is there stays (a clock-in, HR's mark), else absent; the leave half is `leaveHalves`.
      // A clock-in still open holds the `hr.missing_out` placeholder; it goes back to absent until the clock-out, as for a clock-in after the leave.
      const [open] = await tx.select({ id: attendanceDays.id }).from(attendanceDays).where(and(eq(attendanceDays.employeeId, req.employeeId),
        eq(attendanceDays.day, day), eq(attendanceDays.source, 'clock'), isNull(attendanceDays.clockOut)));
      const done = await tx.update(attendanceDays).set({ leaveHalves: 1, unpaidHalves, late: false, ...(open === undefined ? {} : { status: 'absent' }) })
        .where(and(eq(attendanceDays.employeeId, req.employeeId), eq(attendanceDays.day, day))).returning({ id: attendanceDays.id });
      if (done.length === 0) await tx.insert(attendanceDays).values({ employeeId: req.employeeId, day, status: 'absent', source: 'hr', unpaidHalves, leaveHalves: 1 });
      continue;
    }
    await tx.insert(attendanceDays).values({ employeeId: req.employeeId, day, status: 'leave', source: 'hr', unpaidHalves })
      .onConflictDoUpdate({ target: [attendanceDays.employeeId, attendanceDays.day], set: { status: 'leave', late: false, source: 'hr', unpaidHalves, leaveHalves: 0 } });
  }
  await tx.update(leaveRequests).set({ status: 'approved', halves, unpaidHalves: unpaid }).where(eq(leaveRequests.id, id));
  return {};
}

/** Each night at 00:10 India time: the month just ended's accrual for every active employee, and at a year's end the
 * lapse of what's over each type's carry cap. Idempotent (unique index), so a missed night is made up the next. */
export const leaveAccrualJob: JobContract<object | null> = {
  name: 'hr.leave-accrual',
  principal: { kind: 'system', name: 'leave-accrual', permissions: ['leave:approve'] },
  input: z.strictObject({}).nullable(),
  every: '40 18 * * *',
  oneAtATime: true,
};

export const accrueLeave = (ctx: Ctx): Promise<void> => accrueMonth(ctx, addDays(`${today().slice(0, 7)}-01`, -1));

/** The accrual for the month that ends on `lastDay`. */
export async function accrueMonth(ctx: Ctx, lastDay: string): Promise<void> {
  const tx = hrTx(ctx);
  const ended = period(lastDay);
  const [year, month] = ended.label.split('-').map(Number) as [number, number];
  const people = (await tx.select({ id: employees.id, joinedOn: employees.joinedOn }).from(employees).where(eq(employees.active, true)))
    .filter((p) => p.joinedOn === null || p.joinedOn <= ended.end);
  const types = await tx.select().from(leaveTypes).where(eq(leaveTypes.active, true));
  const cum = (days: number, k: number) => Math.round((days * 2 * k) / 12);
  const row = (employeeId: string, typeId: string, halves: number, why: string, key: string) => ({ employeeId, typeId, day: ended.end, halves, why, period: key });
  // A person's own days a year stand in for the type's (D-090).
  const own = new Map((await tx.select().from(employeeLeaveDays)).map((r) => [`${r.employeeId} ${r.typeId}`, r.days]));
  const quota = (p: { id: string }, t: { id: string; daysAYear: number }) => own.get(`${p.id} ${t.id}`) ?? t.daysAYear;
  const add = [];
  for (const t of types) for (const p of people) {
    if (t.accrual === 'monthly') add.push(row(p.id, t.id, cum(quota(p, t), month) - cum(quota(p, t), month - 1), 'accrual', ended.label));
  }
  if (add.length > 0) await tx.insert(leaveLedger).values(add.filter((r) => r.halves > 0)).onConflictDoNothing();
  if (month !== 12) return;
  // The year ended: yearly types grant the new year's quota, and what's over the carry cap lapses.
  const lapse = [];
  const grant = [];
  for (const t of types) for (const p of people) {
    // The employee's row is locked, as at ask and decide, so a lapse and an approval take turns.
    await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, p.id)).for('no key update');
    const over = (await balanceOf(ctx, p.id, t.id, ended.end)) - t.carryCap * 2;
    if (over > 0) lapse.push(row(p.id, t.id, -over, 'lapse', String(year)));
    if (t.accrual === 'yearly' && quota(p, t) > 0) grant.push({ ...row(p.id, t.id, quota(p, t) * 2, 'accrual', String(year + 1)), day: addDays(ended.end, 1) });
  }
  if (lapse.length > 0) await tx.insert(leaveLedger).values(lapse).onConflictDoNothing();
  if (grant.length > 0) await tx.insert(leaveLedger).values(grant).onConflictDoNothing();
}
