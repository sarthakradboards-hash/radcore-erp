// lib-payroll's statutory tables (ADR-014 §8, RAD-217): PF, ESIC, professional tax and LWF, as dated rows an admin adds,
// the pattern of GST's rates (D-08). A row is never changed or deleted: a new rate is a new row from its date. Each row
// is seeded or added unchecked, and a month can't be approved on an unchecked row until `payroll:setup` confirms it.
// SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { isNull, sql } from 'drizzle-orm';
import { boolean, char, check, date, index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, money, percent, radcoreTable } from '../columns.ts';

/** PF from a date: the employee's rate, the employer's EPF and EPS rates, EDLI and admin charges, and the wage ceiling. */
export const pfRates = radcoreTable('pf_rates', {
  id: id(),
  effectiveFrom: date({ mode: 'string' }).notNull(),
  employeeRate: percent().notNull(),
  employerEpfRate: percent().notNull(),
  employerEpsRate: percent().notNull(),
  edliRate: percent().notNull(),
  adminRate: percent().notNull(),
  wageCeiling: money().notNull(),
  confirmed: boolean().notNull().default(false),
}, (t) => [uniqueIndex('ux_pf_rates_from').on(t.effectiveFrom)]);

/** ESIC from a date: the two rates and the wage limit; the contribution periods are April to September and October to March. */
export const esicRates = radcoreTable('esic_rates', {
  id: id(),
  effectiveFrom: date({ mode: 'string' }).notNull(),
  employeeRate: percent().notNull(),
  employerRate: percent().notNull(),
  wageLimit: money().notNull(),
  confirmed: boolean().notNull().default(false),
}, (t) => [uniqueIndex('ux_esic_rates_from').on(t.effectiveFrom)]);

/** Professional tax: a state's slab from a date, by the month's gross (`grossTo` null is open-ended). */
export const ptSlabs = radcoreTable('pt_slabs', {
  id: id(),
  state: char({ length: 2 }).notNull(),
  effectiveFrom: date({ mode: 'string' }).notNull(),
  grossFrom: money().notNull(),
  grossTo: money(),
  amount: money().notNull(),
  februaryAmount: money(),
  confirmed: boolean().notNull().default(false),
}, (t) => [
  uniqueIndex('ux_pt_slabs_from').on(t.state, t.effectiveFrom, t.grossFrom),
  check('ck_pt_slabs_range', sql`${t.grossTo} is null or ${t.grossTo} >= ${t.grossFrom}`),
]);

/** Labour welfare fund: a state's amounts from a date, deducted in the listed months (`6,12`). */
export const lwfRates = radcoreTable('lwf_rates', {
  id: id(),
  state: char({ length: 2 }).notNull(),
  effectiveFrom: date({ mode: 'string' }).notNull(),
  employeeAmount: money().notNull(),
  employerAmount: money().notNull(),
  months: text().notNull(),
  confirmed: boolean().notNull().default(false),
}, (t) => [
  uniqueIndex('ux_lwf_rates_from').on(t.state, t.effectiveFrom),
  check('ck_lwf_rates_months', sql`${t.months} ~ '^([1-9]|1[0-2])(,([1-9]|1[0-2]))*$'`),
]);

/** PF, ESIC, PT, LWF or salary TDS paid over for a payroll month by challan (ADR-014 §7, RAD-237): Dr the payable, Cr the bank
 * (`statutory_payment`). Written once; a cancel marks it and posts the mirror. */
export const statutoryPayments = radcoreTable('statutory_payments', {
  id: id(), createdAt: createdMoment(),
  number: text().notNull(),
  scheme: text().notNull(),
  // The payroll month it is for, YYYY-MM.
  month: text().notNull(),
  businessDate: date({ mode: 'string' }).notNull(),
  accountId: uuid().notNull(),
  challanNumber: boundedText({ max: 40 }).notNull(),
  amount: money().notNull(),
  // Set by its posting, in the same save.
  postedEntryId: uuid(),
  cancelledAt: timestamp({ withTimezone: true }),
  cancelReason: boundedText({ max: 500 }),
  cancelEntryId: uuid(),
}, (t) => [
  check('ck_statutory_payments_scheme', sql`${t.scheme} in ('pf', 'esic', 'pt', 'lwf', 'tds')`),
  check('ck_statutory_payments_month', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  check('ck_statutory_payments_positive', sql`${t.amount} > 0`),
  check('ck_statutory_payments_cancelled', sql`(${t.cancelledAt} is null) = (${t.cancelEntryId} is null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  uniqueIndex('ux_statutory_payments_number').on(t.number),
  // A challan pays once; a cancelled one's number may be recorded again.
  uniqueIndex('ux_statutory_payments_challan').on(t.scheme, t.challanNumber).where(isNull(t.cancelledAt)),
  index('ix_statutory_payments_month').on(t.month, t.scheme),
  index('ix_statutory_payments_page').on(t.businessDate, t.createdAt, t.id),
]);
