// lib-hr's attendance (ADR-014 §4, RAD-214). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument. Kept, never
// deleted (D-12): a correction changes a day and records its before and after with a reason.
import { isNotNull, isNull, sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { employees } from './tables.ts';

/** One employee's day: from the clock, or HR's or a manager's mark, which a clock never overwrites (RC-099). A day
 * with no row is worked out when read: a holiday, the weekly off, or absent. */
export const attendanceDays = radcoreTable('attendance_days', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  day: date({ mode: 'string' }).notNull(),
  status: text().notNull(),
  source: text().notNull(),
  clockIn: timestamp({ withTimezone: true }),
  clockOut: timestamp({ withTimezone: true }),
  late: boolean().notNull().default(false),
  // Halves of this day's leave that are unpaid, frozen when the leave was approved (RAD-216 reads it, never the request).
  unpaidHalves: integer().notNull().default(0),
  // 1 when half of this day is leave beside a worked half: `status` is then the worked half's, and `unpaidHalves` counts the leave half (ADR-014 §4).
  leaveHalves: integer().notNull().default(0),
}, (t) => [
  check('ck_attendance_days_leave_halves', sql`${t.leaveHalves} between 0 and 1`),
  check('ck_attendance_days_unpaid', sql`${t.unpaidHalves} between 0 and 2`),
  uniqueIndex('ux_attendance_days_day').on(t.employeeId, t.day),
  check('ck_attendance_days_status', sql`${t.status} in ('present', 'half_day', 'absent', 'leave', 'holiday', 'weekly_off')`),
  check('ck_attendance_days_source', sql`${t.source} in ('clock', 'hr')`),
  check('ck_attendance_days_out', sql`${t.clockOut} is null or (${t.clockIn} is not null and ${t.clockOut} >= ${t.clockIn})`),
]);

/** A change to a day by HR or the employee's manager: before (null when the day had no row) and after, with why. */
export const attendanceCorrections = radcoreTable('attendance_corrections', {
  id: id(),
  dayId: uuid().notNull().references(() => attendanceDays.id, { onDelete: 'restrict' }),
  before: text(),
  after: text().notNull(),
  beforeLate: boolean(),
  afterLate: boolean().notNull(),
  reason: boundedText({ max: 500 }).notNull(),
}, (t) => [
  index('ix_attendance_corrections_day').on(t.dayId),
]);

/** A paid holiday for everyone. */
export const holidays = radcoreTable('holidays', {
  id: id(),
  day: date({ mode: 'string' }).notNull(),
  name: boundedText({ max: 80 }).notNull(),
}, (t) => [
  uniqueIndex('ux_holidays_day').on(t.day),
]);

/** A month payroll has approved or paid: no day in it changes (`month_closed`, ADR-014 §4). Payroll closes and reopens it. */
export const monthLocks = radcoreTable('month_locks', {
  id: id(),
  month: text().notNull(),
  closed: boolean().notNull(),
  // A leaver's final settlement closes the month for that person alone (RAD-219); null is the whole month's lock.
  employeeId: uuid().references(() => employees.id, { onDelete: 'restrict' }),
}, (t) => [
  uniqueIndex('ux_month_locks_month').on(t.month).where(isNull(t.employeeId)),
  uniqueIndex('ux_month_locks_employee').on(t.employeeId, t.month).where(isNotNull(t.employeeId)),
]);
