// lib-payroll's salary and bank details (ADR-014 §3, RAD-213). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
// A change is a new row from a date, proposed and then approved by a second person (maker-checker); a row is never
// rewritten or deleted (D-12). The one in force on a day is the latest approved `from_date` on or before it.
import { sql } from 'drizzle-orm';
import { boolean, check, date, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, money, radcoreTable } from '../columns.ts';
import { employees } from '../hr/tables.ts';

/** A monthly salary structure from a date: basic, HRA, other allowances, and whether PF is on the full basic. */
export const salaryHistory = radcoreTable('salary_history', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  fromDate: date({ mode: 'string' }).notNull(),
  basic: money().notNull(),
  hra: money().notNull(),
  otherAllowances: money().notNull(),
  pfOnFullBasic: boolean().notNull(),
  status: text().notNull().default('pending'),
  // `from_date` until rejected, then null: unique, so one live change per date and a correction is a new date.
  liveFrom: date({ mode: 'string' }),
}, (t) => [
  uniqueIndex('ux_salary_history_date').on(t.employeeId, t.liveFrom),
  check('ck_salary_history_live', sql`${t.liveFrom} is not distinct from (case when ${t.status} = 'rejected' then null else ${t.fromDate} end)`),
  check('ck_salary_history_status', sql`${t.status} in ('pending', 'approved', 'rejected')`),
]);

/** The account salary is paid into, from a date. */
export const bankAccounts = radcoreTable('bank_accounts', {
  id: id(),
  employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'restrict' }),
  fromDate: date({ mode: 'string' }).notNull(),
  holder: boundedText({ max: 120 }).notNull(),
  accountNumber: boundedText({ max: 18 }).notNull(),
  ifsc: text().notNull(),
  status: text().notNull().default('pending'),
  // `from_date` until rejected, then null: unique, so one live change per date and a correction is a new date.
  liveFrom: date({ mode: 'string' }),
}, (t) => [
  uniqueIndex('ux_bank_accounts_date').on(t.employeeId, t.liveFrom),
  check('ck_bank_accounts_live', sql`${t.liveFrom} is not distinct from (case when ${t.status} = 'rejected' then null else ${t.fromDate} end)`),
  check('ck_bank_accounts_status', sql`${t.status} in ('pending', 'approved', 'rejected')`),
  check('ck_bank_accounts_number', sql`${t.accountNumber} ~ '^[0-9]{9,18}$'`),
  check('ck_bank_accounts_ifsc', sql`${t.ifsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`),
]);
