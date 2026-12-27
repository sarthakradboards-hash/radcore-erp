// The hr module's tables (ADR-005, M2-14 / RAD-92): the employee master. SQL zone (ADR-002 §3): `sql` only in a
// generated column. Pay, salary history and bank details come with payroll (M6-03), not here.
import { sql } from 'drizzle-orm';
import { boolean, char, check, date, index, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { users } from '../platform/tables.ts';

/** A person who works here. Phone (E.164) and email are pii(). Switched off, never deleted (ADR-005 §3, D-12). */
export const employees = radcoreTable('employees', {
  id: id(),
  code: boundedText({ max: 20 }).notNull(),
  name: boundedText({ max: 120 }).notNull(),
  phone: boundedText({ max: 16 }),
  email: boundedText({ max: 254 }),
  // The email as someone with pay:read last confirmed it for payslips (ADR-014 §9, RAD-238): a payslip goes to `email` only while the two are equal.
  payslipEmail: boundedText({ max: 254 }),
  designation: boundedText({ max: 80 }),
  joinedOn: date({ mode: 'string' }),
  active: boolean().notNull().default(true),
  codeKey: text().notNull().generatedAlwaysAs(sql`upper(btrim(code))`),
  // Set at hire (ADR-014 §2, RAD-212): the manager is another employee; the work state (its GST state code) decides PT and LWF.
  department: boundedText({ max: 80 }),
  managerId: uuid().references((): AnyPgColumn => employees.id, { onDelete: 'restrict' }),
  workState: char({ length: 2 }),
  // The statutory numbers (ADR-014 §2, RAD-217): personal data, shown only with pii:read.
  pan: boundedText({ max: 10 }),
  uan: boundedText({ max: 12 }),
  esicNumber: boundedText({ max: 17 }),
  // Whether the employer's PF share is split into EPS (false: someone outside EPS, the whole share goes to EPF), and whether the
  // professional tax is waived for them (a state's exemption, such as Maharashtra's for women to a limit). HR sets both (RAD-217).
  epsMember: boolean().notNull().default(true),
  ptExempt: boolean().notNull().default(false),
  // An exit (ADR-014 §10, RAD-219): the last working day and why. The sign-in goes off and `active` clears the day after.
  exitOn: date({ mode: 'string' }),
  exitKind: text(),
  exitReason: boundedText({ max: 300 }),
  // Their sign-in, given through the user invite under users:write; one each.
  userId: uuid().references(() => users.id, { onDelete: 'restrict' }),
}, (t) => [
  uniqueIndex('ux_employees_code_key').on(t.codeKey),
  uniqueIndex('ux_employees_user').on(t.userId),
  index('ix_employees_manager').on(t.managerId),
  check('ck_employees_manager', sql`${t.managerId} <> ${t.id}`),
  check('ck_employees_exit', sql`(${t.exitOn} is null) = (${t.exitKind} is null)`),
  check('ck_employees_exit_kind', sql`${t.exitKind} in ('resignation', 'termination')`),
  check('ck_employees_work_state', sql`${t.workState} ~ '^[0-9]{2}$'`),
]);
