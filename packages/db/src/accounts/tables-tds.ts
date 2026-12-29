// lib-accounts' TDS (M5-10, RAD-158; ADR-009 §4, §10). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, primaryKey, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, money, percent, radcoreTable } from '../columns.ts';
import { accounts, journalEntries, parties, payments } from './tables.ts';

/** A TDS section (CA-18), seeded: `individual` is a PAN's fourth letter P or H. */
export const tdsSections = radcoreTable('tds_sections', {
  id: id(),
  code: text().notNull(),
  name: boundedText({ max: 120 }).notNull(),
  act2025: boundedText({ max: 40 }).notNull(),
  act1961: boundedText({ max: 40 }).notNull(),
  payee: text().notNull(),
}, (t) => [
  check('ck_tds_sections_code', sql`${t.code} ~ '^[0-9A-Z][0-9A-Z-]{1,19}$'`),
  check('ck_tds_sections_payee', sql`${t.payee} in ('individual', 'other', 'any')`),
  uniqueIndex('ux_tds_sections_code').on(t.code),
]);

/** A section's rate from a date (ADR-009 §4; no-PAN: CA-20): crossing the yearly limit taxes the `whole` base or the
 * `excess`. Corrected in place, never deleted; unconfirmed until the CA signs it (D-08). */
export const tdsRates = radcoreTable('tds_rates', {
  id: id(),
  sectionId: uuid().notNull().references(() => tdsSections.id, { onDelete: 'restrict' }),
  effectiveFrom: date({ mode: 'string' }).notNull(),
  rate: percent().notNull(),
  rateNoPan: percent().notNull(),
  singleLimit: money(),
  yearlyLimit: money(),
  limitKind: text().notNull().default('whole'),
  source: boundedText({ max: 200 }).notNull(),
  note: boundedText({ max: 500 }),
  confirmed: boolean().notNull().default(false),
}, (t) => [
  check('ck_tds_rates_limit_kind', sql`${t.limitKind} in ('whole', 'excess')`),
  check('ck_tds_rates_excess', sql`${t.limitKind} = 'whole' or ${t.yearlyLimit} is not null`),
  check('ck_tds_rates_no_pan', sql`${t.rateNoPan} >= ${t.rate}`),
  uniqueIndex('ux_tds_rates_section_from').on(t.sectionId, t.effectiveFrom),
]);

/** A party's TDS terms (ADR-009 §4; RAD-158; CA-20), beside the party so the two tables don't import each other. */
export const partyTds = radcoreTable('party_tds', {
  partyId: uuid().primaryKey().references(() => parties.id, { onDelete: 'restrict' }),
  defaultSectionId: uuid().references(() => tdsSections.id, { onDelete: 'restrict' }),
  panInoperative: boolean().notNull().default(false),
}, (t) => [index('ix_party_tds_section').on(t.defaultSectionId)]);

/** A payment's TDS section (ADR-009 §4, the architect on RAD-158): an advance deducts on its gross as it posts. A
 * different figure from `expected` is refused (tds_mismatch). */
export const paymentTds = radcoreTable('payment_tds', {
  paymentId: uuid().primaryKey().references(() => payments.id, { onDelete: 'restrict' }),
  sectionId: uuid().notNull().references(() => tdsSections.id, { onDelete: 'restrict' }),
  expected: money(),
}, (t) => [index('ix_payment_tds_section').on(t.sectionId)]);

/** Every booking line with a TDS section (ADR-009 §4), even one deducting nothing. A cancel writes a negated reversal,
 * so the year's sums are one indexed read on (party, section, year). */
export const tdsDeductions = radcoreTable('tds_deductions', {
  id: id(), createdAt: createdMoment(),
  sourceTable: text().notNull(),
  sourceId: uuid().notNull(),
  sourceLineId: uuid().notNull(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  sectionId: uuid().notNull().references(() => tdsSections.id, { onDelete: 'restrict' }),
  financialYear: date({ mode: 'string' }).notNull(),
  businessDate: date({ mode: 'string' }).notNull(),
  base: money({ signed: true }).notNull(),
  rate: percent().notNull(),
  noPanRate: boolean().notNull(),
  amount: money({ signed: true }).notNull(),
  reversesId: uuid().references((): AnyPgColumn => tdsDeductions.id, { onDelete: 'restrict' }),
  // Vyapar's, paid to the government before the cut-over (RAD-166, ADR-009 §14): counted in the year's sums, never
  // deposited again, and not in TDS Payable.
  depositedBeforeCutOver: boolean().notNull().default(false),
}, (t) => [
  check('ck_tds_deductions_source_table', sql`${t.sourceTable} ~ '^[a-z][a-z0-9_]*$'`),
  check('ck_tds_deductions_year', sql`extract(month from ${t.financialYear}) = 4 and extract(day from ${t.financialYear}) = 1`),
  check('ck_tds_deductions_sign', sql`(${t.reversesId} is null) = (${t.base} >= 0 and ${t.amount} >= 0)`),
  index('ix_tds_deductions_year').on(t.partyId, t.sectionId, t.financialYear),
  index('ix_tds_deductions_source').on(t.sourceTable, t.sourceId),
  index('ix_tds_deductions_section').on(t.sectionId),
  uniqueIndex('ux_tds_deductions_reverses').on(t.reversesId),
]);

/** A TDS deposit (ADR-009 §4, F18): a challan paying deductions in full, posted at once (Dr TDS Payable, Cr the bank).
 * Never cancelled here: its correction waits on CA-22 (M7). */
export const tdsDeposits = radcoreTable('tds_deposits', {
  id: id(), createdAt: createdMoment(),
  number: text().notNull(),
  businessDate: date({ mode: 'string' }).notNull(),
  challanNumber: boundedText({ max: 20 }).notNull(),
  bsrCode: text().notNull(),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  amount: money().notNull(),
  // Set by its posting, in the same save.
  postedEntryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_tds_deposits_bsr_code', sql`${t.bsrCode} ~ '^[0-9]{7}$'`),
  check('ck_tds_deposits_challan', sql`btrim(${t.challanNumber}) <> ''`),
  uniqueIndex('ux_tds_deposits_number').on(t.number),
  index('ix_tds_deposits_account').on(t.accountId),
  index('ix_tds_deposits_entry').on(t.postedEntryId),
  index('ix_tds_deposits_page').on(t.businessDate, t.createdAt, t.id),
]);

/** A deduction is deposited once, and a reversal never. */
export const tdsDepositLines = radcoreTable('tds_deposit_lines', {
  depositId: uuid().notNull().references(() => tdsDeposits.id, { onDelete: 'restrict' }),
  deductionId: uuid().notNull().references(() => tdsDeductions.id, { onDelete: 'restrict' }),
}, (t) => [
  primaryKey({ name: 'pk_tds_deposit_lines', columns: [t.depositId, t.deductionId] }),
  uniqueIndex('ux_tds_deposit_lines_deduction').on(t.deductionId),
]);
