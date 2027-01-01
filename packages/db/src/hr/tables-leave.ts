// lib-hr's leave (ADR-014 §5, RAD-215). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument. Kept, never deleted
// (D-12). Days are held as halves (a half day is 1), so a balance is exact whole numbers.
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { employees } from './tables.ts';

/** A kind of leave and its rules (D-14): a year's quota, how it accrues, what carries over, whether it's paid. */
export const leaveTypes = radcoreTable('leave_types', {
  id: id(),
  name: boundedText({ max: 40 }).notNull(),
  paid: boolean().notNull().default(true),
  daysAYear: integer().notNull(),
  accrual: text().notNull().default('monthly'),
  carryCap: integer().notNull().default(0),
  encashed: boolean().notNull().default(false),
  active: boolean().notNull().default(true),
}, (t) => [
  uniqueIndex('ux_leave_types_name').on(t.name),
  check('ck_leave_types_accrual', sql`${t.accrual} in ('monthly', 'yearly')`),
  check('ck_leave_types_days', sql`${t.daysAYear} between 0 and 366 and ${t.carryCap} between 0 and 366`),
]);

/** Every change to a balance: accruals, days taken, and the year-end lapse. The balance is their sum. `period` names
 * the month (or year) an accrual or lapse is for, once only. */
export const leaveLedger = radcoreTable('leave_ledger', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  typeId: uuid().notNull().references(() => leaveTypes.id, { onDelete: 'restrict' }),
  day: date({ mode: 'string' }).notNull(),
  halves: integer().notNull(),
  why: text().notNull(),
  period: text(),
}, (t) => [
  uniqueIndex('ux_leave_ledger_period').on(t.employeeId, t.typeId, t.why, t.period),
  index('ix_leave_ledger_employee').on(t.employeeId, t.typeId),
  index('ix_leave_ledger_type').on(t.typeId),
  check('ck_leave_ledger_why', sql`${t.why} in ('accrual', 'taken', 'lapse')`),
  check('ck_leave_ledger_period', sql`(${t.why} in ('accrual', 'lapse')) = (${t.period} is not null)`),
]);

/** Someone's ask for leave from one day to another (a half day when `half`), decided by their manager or HR. `halves`
 * is the working days it covers; `unpaidHalves` is what the balance didn't cover (for payroll). */
export const leaveRequests = radcoreTable('leave_requests', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  typeId: uuid().notNull().references(() => leaveTypes.id, { onDelete: 'restrict' }),
  fromDay: date({ mode: 'string' }).notNull(),
  toDay: date({ mode: 'string' }).notNull(),
  half: boolean().notNull().default(false),
  halves: integer().notNull(),
  unpaidHalves: integer().notNull().default(0),
  note: boundedText({ max: 300 }),
  status: text().notNull().default('pending'),
  reason: boundedText({ max: 300 }),
}, (t) => [
  index('ix_leave_requests_employee').on(t.employeeId, t.fromDay),
  index('ix_leave_requests_type').on(t.typeId),
  check('ck_leave_requests_status', sql`${t.status} in ('pending', 'approved', 'rejected')`),
  check('ck_leave_requests_range', sql`${t.toDay} >= ${t.fromDay} and (not ${t.half} or ${t.toDay} = ${t.fromDay})`),
  check('ck_leave_requests_halves', sql`${t.halves} > 0 and ${t.unpaidHalves} between 0 and ${t.halves}`),
]);

/** A person's own weekly off from a day on (D-090); `weekday` null is none, `company` the company's day again. The latest
 * row on or before a day decides it, and with no row the company's setting does. */
export const employeeWeeklyOffs = radcoreTable('employee_weekly_offs', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  fromDay: date({ mode: 'string' }).notNull(),
  weekday: text(),
}, (t) => [
  uniqueIndex('ux_employee_weekly_offs_day').on(t.employeeId, t.fromDay),
  check('ck_employee_weekly_offs_weekday', sql`${t.weekday} in ('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'company')`),
]);

/** A person's own days a year of a leave type (D-090), over the type's quota; 0 gives none, null goes back to the type's. */
export const employeeLeaveDays = radcoreTable('employee_leave_days', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  typeId: uuid().notNull().references(() => leaveTypes.id, { onDelete: 'restrict' }),
  days: integer(),
}, (t) => [
  uniqueIndex('ux_employee_leave_days_type').on(t.employeeId, t.typeId),
  index('ix_employee_leave_days_type').on(t.typeId),
  check('ck_employee_leave_days_days', sql`${t.days} between 0 and 366`),
]);
