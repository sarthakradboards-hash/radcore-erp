// Attendance (ADR-014 §4, RAD-214): the clock in My work, the month's register, and corrections that keep before and
// after. shortcut: no clock window or work-place radius yet.
import { attendanceCorrections, attendanceDays, employees, holidays, hrTx } from '@radcore/db/hr';
import { addDays, momentToIndiaTime, period } from '@radcore/lib-common';
import { AppError, principalsOf, today, type Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import type { z } from 'zod';
import type { addHoliday, attendanceDays as daysContract, attendanceMonth, clock, correctDay, listHolidays, myClock } from '../contract-attendance.ts';
import { refuseIfClosed } from './month-locks.ts';
import { weeklyOffs } from './time-off.ts';
import { CLOCK_CLOSE_HOURS, HALF_DAY_BELOW, LATE_AFTER, LATES_PER_HALF_DAY, MISSING_OUT, SHIFT_START, WEEKLY_OFF } from '../settings.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
type Status = 'present' | 'half_day' | 'absent' | 'leave' | 'holiday' | 'weekly_off';

/** The caller's own employee record, if they have one. */
export async function mine(ctx: Ctx) {
  if (ctx.principal.kind !== 'user') return undefined;
  const [e] = await hrTx(ctx).select({ id: employees.id }).from(employees).where(eq(employees.userId, ctx.principal.userId));
  return e;
}

/** GET /me/clock: the open clock-in, else today's row. */
export async function clockNow(ctx: Ctx): Promise<Out<typeof myClock>> {
  const me = await mine(ctx);
  if (me === undefined) return { linked: false, clockIn: null, clockOut: null, late: false };
  const since = new Date(Date.now() - ctx.settings.get(CLOCK_CLOSE_HOURS) * 3_600_000);
  const [d] = await hrTx(ctx).select().from(attendanceDays).where(and(eq(attendanceDays.employeeId, me.id), gte(attendanceDays.day, addDays(today(), -1))))
    .orderBy(desc(attendanceDays.day)).limit(2).then((rows) => rows.filter((r) => r.day === today() || (r.clockOut === null && r.clockIn !== null && r.clockIn >= since)));
  return { linked: true, clockIn: d?.clockIn?.toISOString() ?? null, clockOut: d?.clockOut?.toISOString() ?? null, late: d?.late ?? false };
}

/** POST /me/clock. */
export async function clockIt(ctx: Ctx, { direction }: In<typeof clock>): Promise<Out<typeof clock>> {
  const me = await mine(ctx);
  if (me === undefined) throw new AppError('not_an_employee', 'You have no employee record, so there is nothing to clock');
  const tx = hrTx(ctx);
  const now = new Date();
  if (direction === 'in') {
    const [onDay] = await tx.select({ source: attendanceDays.source, status: attendanceDays.status, leaveHalves: attendanceDays.leaveHalves, id: attendanceDays.id })
      .from(attendanceDays).where(and(eq(attendanceDays.employeeId, me.id), eq(attendanceDays.day, today()))).for('update');
    if (onDay?.status === 'leave') throw new AppError('on_leave', 'You are on leave today, so there is nothing to clock');
    // Half a day of leave leaves the other half to be clocked: the row keeps its leave and takes the clock-in (no late mark, no missing-out half day).
    if (onDay?.leaveHalves === 1 && onDay.source === 'hr' && onDay.status === 'absent') {
      await tx.update(attendanceDays).set({ source: 'clock', clockIn: now }).where(eq(attendanceDays.id, onDay.id));
      return {};
    }
    if (onDay?.source === 'hr') throw new AppError('day_marked', 'HR has marked today, so it can’t be clocked');
    const [h = 0, m = 0] = ctx.settings.get(SHIFT_START).split(':').map(Number);
    const at = momentToIndiaTime(now).slice(11).split(':').map(Number);
    const late = (at[0] ?? 0) * 60 + (at[1] ?? 0) > h * 60 + m + ctx.settings.get(LATE_AFTER);
    // `hr.missing_out` (a half day) until the clock-out says otherwise: a day with no clock-out stays so until corrected.
    const made = await tx.insert(attendanceDays).values({ employeeId: me.id, day: today(), status: ctx.settings.get(MISSING_OUT), source: 'clock', clockIn: now, late })
      .onConflictDoNothing().returning({ id: attendanceDays.id });
    if (made.length === 0) throw new AppError('clocked_in', 'You have clocked in today already');
    return {};
  }
  const since = new Date(now.getTime() - ctx.settings.get(CLOCK_CLOSE_HOURS) * 3_600_000);
  const [open] = await tx.select().from(attendanceDays).where(and(eq(attendanceDays.employeeId, me.id), eq(attendanceDays.source, 'clock'),
    isNull(attendanceDays.clockOut), gte(attendanceDays.clockIn, since))).orderBy(desc(attendanceDays.clockIn)).limit(1).for('update');
  if (open?.clockIn == null) throw new AppError('not_clocked_in', 'You are not clocked in');
  const hours = (now.getTime() - open.clockIn.getTime()) / 3_600_000;
  await tx.update(attendanceDays).set({ clockOut: now, status: open.leaveHalves === 1 || hours >= ctx.settings.get(HALF_DAY_BELOW) ? 'present' : 'half_day' }).where(eq(attendanceDays.id, open.id));
  return {};
}

type Row = typeof attendanceDays.$inferSelect;
type Day = { day: string; status: Status; source: 'clock' | 'hr' | 'rule'; late: boolean; row: Row | undefined };

/** What a day with no row is. */
const unmarked = (d: string, holidayDays: ReadonlySet<string>, isOff: (day: string) => boolean): Status => (holidayDays.has(d) ? 'holiday' : isOff(d) ? 'weekly_off' : 'absent');

/** A month's days up to today: the stored row, else a holiday, the weekly off, or absent. */
function daysOf(month: string, rows: readonly Row[], holidayDays: ReadonlySet<string>, joinedOn: string | null, exitOn: string | null, isOff: (day: string) => boolean): Day[] {
  const { start, end } = period(`${month}-01`);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: Day[] = [];
  for (let d = start; d <= end && d <= today() && (exitOn === null || d <= exitOn); d = addDays(d, 1)) {
    if (joinedOn !== null && d < joinedOn) continue;
    const row = byDay.get(d);
    out.push(row !== undefined ? { day: d, status: row.status as Status, source: row.source as 'clock' | 'hr', late: row.late, row }
      : { day: d, status: unmarked(d, holidayDays, isOff), source: 'rule', late: false, row });
  }
  return out;
}

export const holidaySet = async (ctx: Ctx, from: string, to: string) =>
  new Set((await hrTx(ctx).select({ day: holidays.day }).from(holidays).where(and(gte(holidays.day, from), lte(holidays.day, to)))).map((h) => h.day));

/** The register's page: a month's totals for this many people at a time, by code. */
const PAGE = 1000;

/** Whom the caller sees in a month: everyone with attendance:read, else themself and the people who report to them. Someone who left
 * stays in the months up to and including their last day, since the final settlement reads them (ADR-014 §10). One person, or a
 * page after a code, when asked: the page is PAGE + 1 long, the extra one saying there is more. */
async function visible(ctx: Ctx, start: string, o: { after?: string | undefined; id?: string } = {}) {
  const tx = hrTx(ctx);
  const cols = { id: employees.id, code: employees.code, name: employees.name, joinedOn: employees.joinedOn, managerId: employees.managerId, exitOn: employees.exitOn };
  const here = and(or(eq(employees.active, true), gte(employees.exitOn, start)), o.after === undefined ? undefined : gt(employees.code, o.after),
    o.id === undefined ? undefined : eq(employees.id, o.id));
  if (ctx.can('attendance:read')) return tx.select(cols).from(employees).where(here).orderBy(asc(employees.code)).limit(PAGE + 1);
  const me = await mine(ctx);
  if (me === undefined) return [];
  return (await tx.select(cols).from(employees).where(here).orderBy(asc(employees.code)))
    .filter((e) => e.id === me.id || e.managerId === me.id);
}

/** GET /hr/attendance. */
export async function monthTotals(ctx: Ctx, { month, after }: In<typeof attendanceMonth>): Promise<Out<typeof attendanceMonth>> {
  const { start, end } = period(`${month}-01`);
  const more = await visible(ctx, start, { after });
  const people = more.slice(0, PAGE);
  const rows = people.length === 0 ? [] : await hrTx(ctx).select().from(attendanceDays)
    .where(and(inArray(attendanceDays.employeeId, people.map((p) => p.id)), gte(attendanceDays.day, start), lte(attendanceDays.day, end)));
  const hol = await holidaySet(ctx, start, end);
  const per = ctx.settings.get(LATES_PER_HALF_DAY);
  const isOff = await weeklyOffs(ctx, ctx.settings.get(WEEKLY_OFF), people.map((p) => p.id));
  return { items: people.map((p) => {
    const ds = daysOf(month, rows.filter((r) => r.employeeId === p.id), hol, p.joinedOn, p.exitOn, (d) => isOff(p.id, d));
    const n = (s: Status) => ds.filter((d) => d.status === s).length;
    const late = ds.filter((d) => d.late).length;
    return { id: p.id, code: p.code, name: p.name, present: n('present'), halfDay: n('half_day'), absent: n('absent'), late,
      weeklyOff: n('weekly_off'), holiday: n('holiday'), leave: n('leave'), lateHalfDays: per === 0 ? 0 : Math.floor(late / per) };
  }), next: more.length > PAGE ? people[PAGE - 1]?.code ?? null : null };
}

/** Who may correct this employee's days: attendance:write, or their manager. */
async function mayCorrect(ctx: Ctx, managerId: string | null): Promise<boolean> {
  return ctx.can('attendance:write') || (managerId !== null && (await mine(ctx))?.id === managerId);
}

/** GET /hr/attendance/days: not_found for anyone the caller may not see. */
export async function dayList(ctx: Ctx, { employeeId, month }: In<typeof daysContract>): Promise<Out<typeof daysContract>> {
  const { start, end } = period(`${month}-01`);
  const person = (await visible(ctx, start, { id: employeeId }))[0];
  if (person === undefined) throw new AppError('not_found', 'There is no such employee');
  const tx = hrTx(ctx);
  const rows = await tx.select().from(attendanceDays).where(and(eq(attendanceDays.employeeId, employeeId), gte(attendanceDays.day, start), lte(attendanceDays.day, end)));
  const fixes = rows.length === 0 ? [] : await tx.select().from(attendanceCorrections).where(inArray(attendanceCorrections.dayId, rows.map((r) => r.id)))
    .orderBy(asc(attendanceCorrections.createdAt), asc(attendanceCorrections.id));
  const who = await principalsOf(ctx, fixes.map((f) => f.createdBy));
  const isOff = await weeklyOffs(ctx, ctx.settings.get(WEEKLY_OFF), [employeeId]);
  return { name: person.name, mayCorrect: await mayCorrect(ctx, person.managerId),
    days: daysOf(month, rows, await holidaySet(ctx, start, end), person.joinedOn, person.exitOn, (d) => isOff(employeeId, d)).map((d) => ({
      day: d.day, status: d.status, source: d.source, late: d.late, clockIn: d.row?.clockIn?.toISOString() ?? null, clockOut: d.row?.clockOut?.toISOString() ?? null,
      corrections: fixes.filter((f) => f.dayId === d.row?.id).map((f) => ({ before: f.before, after: f.after, beforeLate: f.beforeLate, afterLate: f.afterLate, reason: f.reason, by: who(f.createdBy), at: f.createdAt.toISOString() })),
    })) };
}

/** POST /hr/attendance/corrections: sets the day as HR's mark and keeps what it was and why. */
export async function correct(ctx: Ctx, { employeeId, day, status, late, reason }: In<typeof correctDay>): Promise<Out<typeof correctDay>> {
  const tx = hrTx(ctx);
  // The employee's row is locked first, so two corrections of one person's day take turns (no 23505 between them).
  const [e] = await tx.select({ managerId: employees.managerId, joinedOn: employees.joinedOn }).from(employees).where(eq(employees.id, employeeId)).for('no key update');
  if (e === undefined) throw new AppError('not_found', 'There is no such employee');
  // Nobody corrects their own day (ADR-014 §4): HR or their manager does.
  if ((await mine(ctx))?.id === employeeId) throw new AppError('own_attendance', 'You can’t correct your own attendance: HR or your manager must');
  if (!(await mayCorrect(ctx, e.managerId))) throw new AppError('not_your_team', 'Only HR or their manager can correct this person’s attendance');
  // After who may, so no one learns when someone joined by probing.
  if (day > today() || (e.joinedOn !== null && day < e.joinedOn)) throw new AppError('day_out_of_range', 'Choose a day from when they joined up to today');
  await refuseIfClosed(ctx, [day], employeeId);
  const [old] = await tx.select().from(attendanceDays).where(and(eq(attendanceDays.employeeId, employeeId), eq(attendanceDays.day, day))).for('update');
  // What the register shows now: saying it again is no correction, and leaves no line in the history.
  const shown = old ?? { late: false, status: unmarked(day, await holidaySet(ctx, day, day), await weeklyOffs(ctx, ctx.settings.get(WEEKLY_OFF), [employeeId]).then((isOff) => (d: string) => isOff(employeeId, d))) };
  if (shown.status === status && shown.late === late) throw new AppError('nothing_changed', 'Nothing changes: choose another status or late mark');
  const dayId = old === undefined ? (await tx.insert(attendanceDays).values({ employeeId, day, status, late, source: 'hr' })
    .onConflictDoUpdate({ target: [attendanceDays.employeeId, attendanceDays.day], set: { status, late, source: 'hr' } }).returning({ id: attendanceDays.id }))[0]?.id ?? ''
    : (await tx.update(attendanceDays).set({ status, late, source: 'hr' }).where(eq(attendanceDays.id, old.id)).returning({ id: attendanceDays.id }))[0]?.id ?? '';
  await tx.insert(attendanceCorrections).values({ dayId, before: old?.status ?? null, after: status, beforeLate: old?.late ?? null, afterLate: late, reason });
  return {};
}

/** GET /hr/holidays. */
export async function holidayList(ctx: Ctx): Promise<Out<typeof listHolidays>> {
  return { items: await hrTx(ctx).select({ id: holidays.id, day: holidays.day, name: holidays.name }).from(holidays).orderBy(desc(holidays.day)).limit(500) };
}

/** POST /hr/holidays. */
export async function newHoliday(ctx: Ctx, { day, name }: In<typeof addHoliday>): Promise<Out<typeof addHoliday>> {
  const [row] = await hrTx(ctx).insert(holidays).values({ day, name }).onConflictDoNothing().returning({ id: holidays.id });
  if (row === undefined) throw new AppError('date_taken', 'That day is a holiday already');
  return { id: row.id };
}
