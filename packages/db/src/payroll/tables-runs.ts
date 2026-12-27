// lib-payroll's months, payslips, advances and payment batches (ADR-014 §6, RAD-216). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument. Kept, never deleted (D-12). Every figure is a pay figure (D-20): seen only with pay:read.
import { isNotNull, isNull, sql } from 'drizzle-orm';
import { check, date, index, integer, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, json, money, radcoreTable } from '../columns.ts';
import { employees } from '../hr/tables.ts';

/** One month's run: prepared (`open`), then `approved`, then `paid`. `rules` is the hr.* and payroll.* settings it uses,
 * copied when it was first prepared, so a re-prepare or reopen works it out on those, not today's (RC-013). */
export const payrollMonths = radcoreTable('payroll_months', {
  id: id(),
  month: text().notNull(),
  kind: text().notNull().default('regular'),
  status: text().notNull().default('open'),
  rules: json().$type<Record<string, unknown>>().notNull(),
  preparedBy: text().notNull(),
  approvedBy: text(),
  // Everyone who has prepared or approved it, even before a reopen: none of them pays it, and a preparer never approves it.
  preparers: text().array().notNull().default([]),
  approvers: text().array().notNull().default([]),
  // The journal entry posted at approval; the reversal of a reopen is its own entry.
  entryId: uuid(),
  reopenedBecause: boundedText({ max: 500 }),
  // A final settlement is one employee's month (ADR-014 §10): who, and the last working day it pays to.
  employeeId: uuid().references(() => employees.id, { onDelete: 'restrict' }),
  through: date({ mode: 'string' }),
}, (t) => [
  uniqueIndex('ux_payroll_months_regular').on(t.month).where(isNull(t.employeeId)),
  uniqueIndex('ux_payroll_months_final').on(t.employeeId).where(isNotNull(t.employeeId)),
  check('ck_payroll_months_final', sql`(${t.kind} = 'final') = (${t.employeeId} is not null) and (${t.employeeId} is null) = (${t.through} is null)`),
  check('ck_payroll_months_month', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  check('ck_payroll_months_kind', sql`${t.kind} in ('regular', 'final')`),
  check('ck_payroll_months_status', sql`${t.status} in ('open', 'approved', 'paid')`),
]);

/** An advance given to an employee, recovered from later months' pay at `perMonth` until it's cleared. */
export const salaryAdvances = radcoreTable('salary_advances', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  givenOn: date({ mode: 'string' }).notNull(),
  amount: money().notNull(),
  perMonth: money().notNull(),
  entryId: uuid().notNull(),
}, (t) => [
  index('ix_salary_advances_employee').on(t.employeeId),
  check('ck_salary_advances_rate', sql`${t.amount} > 0 and ${t.perMonth} > 0 and ${t.perMonth} <= ${t.amount}`),
]);

/** A payment: some of a month's payslips, paid from one cash or bank account, as one entry for the total. */
export const payrollBatches = radcoreTable('payroll_batches', {
  id: id(),
  monthId: uuid().notNull().references(() => payrollMonths.id, { onDelete: 'restrict' }),
  accountId: uuid().notNull(),
  count: integer().notNull(),
  total: money().notNull(),
  entryId: uuid().notNull(),
}, (t) => [
  index('ix_payroll_batches_month').on(t.monthId),
  check('ck_payroll_batches_count', sql`${t.count} > 0`),
]);

/** One employee's pay for a month. `paidHalves` is the paid days in halves of a day; the earnings are what those days
 * earn at the salary in force on each; `adjustment` (any sign, with a reason) and `tds` are entered per person. */
export const payslips = radcoreTable('payslips', {
  id: id(),
  monthId: uuid().notNull().references(() => payrollMonths.id, { onDelete: 'restrict' }),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  paidHalves: integer().notNull(),
  basic: money().notNull(),
  hra: money().notNull(),
  otherAllowances: money().notNull(),
  adjustment: money({ signed: true }).notNull().default('0'),
  // Leave paid out at a final settlement (ADR-014 §10); no statutory wage.
  encashment: money().notNull().default('0'),
  adjustmentReason: boundedText({ max: 300 }),
  tds: money().notNull().default('0'),
  advanceRecovered: money().notNull().default('0'),
  // Statutory (ADR-014 §8, RAD-217): what is taken from the person, and the employer's own share, each to its own payable.
  pfEmployee: money().notNull().default('0'),
  esicEmployee: money().notNull().default('0'),
  pt: money().notNull().default('0'),
  lwfEmployee: money().notNull().default('0'),
  pfEpf: money().notNull().default('0'),
  pfEps: money().notNull().default('0'),
  pfEdli: money().notNull().default('0'),
  pfAdmin: money().notNull().default('0'),
  esicEmployer: money().notNull().default('0'),
  lwfEmployer: money().notNull().default('0'),
  net: money().notNull(),
  batchId: uuid().references(() => payrollBatches.id, { onDelete: 'restrict' }),
}, (t) => [
  uniqueIndex('ux_payslips_month_employee').on(t.monthId, t.employeeId),
  index('ix_payslips_employee').on(t.employeeId),
  index('ix_payslips_batch').on(t.batchId),
  check('ck_payslips_halves', sql`${t.paidHalves} between 0 and 62`),
  check('ck_payslips_reason', sql`${t.adjustment} = 0 or ${t.adjustmentReason} is not null`),
  check('ck_payslips_sum', sql`${t.net} = ${t.basic} + ${t.hra} + ${t.otherAllowances} + ${t.adjustment} + ${t.encashment} - ${t.tds} - ${t.advanceRecovered}
    - ${t.pfEmployee} - ${t.esicEmployee} - ${t.pt} - ${t.lwfEmployee}`),
]);

/** Where a paid payslip's email stands (ADR-014 §9, RAD-238). `queuedAt` is when a link was made for it (null: no address, so none);
 * it is sent once `sentAt` reaches it, and a resend makes `queuedAt` newer. `linkId` is the unsent link, never its token. */
export const payslipEmails = radcoreTable('payslip_emails', {
  id: id(),
  payslipId: uuid().notNull().references(() => payslips.id, { onDelete: 'restrict' }),
  queuedAt: timestamp({ withTimezone: true }),
  sentAt: timestamp({ withTimezone: true }),
  linkId: uuid(),
  // Why the last try didn't go: `no_mail_account` (nothing is set up to send) or `send_failed` (the job gave up). A new try clears it.
  failure: text(),
}, (t) => [uniqueIndex('ux_payslip_emails_payslip').on(t.payslipId)]);

