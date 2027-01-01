// lib-accounts' tables (ADR-001 §3, §5). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument or a generated column.
import { isNotNull, sql } from 'drizzle-orm';
import { bigint, boolean, check, date, foreignKey, index, numeric, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid,
  type AnyPgColumn } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, json, ledgerDates, money, postingColumns, radcoreTable, trigramIndex } from '../columns.ts';
import { publicLinks } from '../platform/tables.ts';

/** The company (M2-02, RAD-88; D-02 option A): one legal entity, one row, id 1, so the primary key refuses a second
 * (RC-010). Every field an invoice prints is required; the state is the GSTIN's, never a default (RC-112). */
export const company = radcoreTable('company', {
  id: smallint().primaryKey().default(1),
  legalName: boundedText({ max: 200 }).notNull(),
  gstin: text().notNull(),
  stateCode: text().notNull().generatedAlwaysAs(sql`left(gstin, 2)`),
  addressLine1: boundedText({ max: 200 }).notNull(),
  addressLine2: boundedText({ max: 200 }),
  city: boundedText({ max: 100 }).notNull(),
  pincode: text().notNull(),
}, (t) => [
  check('ck_company_one', sql`${t.id} = 1`),
  check('ck_company_gstin', sql`${t.gstin} ~ '^[0-9]{2}[A-Z]{3}[PCHFATBLJG][A-Z][0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'`),
  check('ck_company_pincode', sql`${t.pincode} ~ '^[1-9][0-9]{5}$'`),
]);

/** The financial years opened (ADR-005 §6, RC-111), by 1 April: a ledger row's `fy_start` must be one. */
export const financialYears = radcoreTable('financial_years', {
  start: date({ mode: 'string' }).primaryKey(),
}, (t) => [check('ck_financial_years_start', sql`extract(month from ${t.start}) = 4 and extract(day from ${t.start}) = 1`)]);

/** The period lock (ADR-006 §1, §3; RC-163): nothing posts on or before `locked_through`. A posting reads the row FOR
 * SHARE first and moving the lock takes it FOR UPDATE, so it waits for postings in flight. */
export const periodLock = radcoreTable('period_lock', {
  id: smallint().primaryKey().default(1),
  lockedThrough: date({ mode: 'string' }),
}, (t) => [check('ck_period_lock_one', sql`${t.id} = 1`)]);

/** The chart of accounts (ADR-006 §2). System accounts are seeded and named in code by `system_key`; a trigger lets
 * them be renamed, never removed or re-keyed. `control_kind` says which entry kinds may post (`posting_rules`). A
 * non-system account is switched off only at a zero balance, then takes only a reversal or the year-end close (RA009). */
export const accounts = radcoreTable('accounts', {
  id: id(),
  systemKey: text().unique(),
  name: boundedText({ max: 120 }).notNull(),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
  type: text().notNull(),
  controlKind: text().notNull().default('none'),
  parentId: uuid().references((): AnyPgColumn => accounts.id, { onDelete: 'restrict' }),
  code: text().unique('ux_accounts_code'),
  active: boolean().notNull().default(true),
}, (t) => [
  check('ck_accounts_system_key', sql`${t.systemKey} ~ '^[a-z][a-z0-9_]*$'`),
  check('ck_accounts_type', sql`${t.type} in ('asset', 'liability', 'equity', 'income', 'expense')`),
  check('ck_accounts_control_kind', sql`${t.controlKind} in ('none', 'party', 'stock', 'gdni', 'grni', 'gst', 'tds', 'payroll', 'opening', 'year_close')`),
  check('ck_accounts_control_system', sql`${t.controlKind} = 'none' or ${t.systemKey} is not null`),
  check('ck_accounts_code', sql`${t.code} ~ '^[0-9A-Z][0-9A-Z.-]{0,11}$'`),
  check('ck_accounts_system_active', sql`${t.systemKey} is null or ${t.active}`),
  unique('ux_accounts_name_key').on(t.nameKey),
  unique('ux_accounts_id_control_kind').on(t.id, t.controlKind),
  // For expense categories' accounts (ADR-009 §3): the type and control kind with the id.
  unique('ux_accounts_id_type_control_kind').on(t.id, t.type, t.controlKind),
  index('ix_accounts_parent_id').on(t.parentId),
]);

/** Which entry kinds may post to each control kind (ADR-006 §2, RC-093): seeded, read-only, lib-common's POSTING_RULES. */
export const postingRules = radcoreTable('posting_rules', {
  controlKind: text().notNull(),
  entryKind: text().notNull(),
}, (t) => [primaryKey({ name: 'pk_posting_rules', columns: [t.controlKind, t.entryKind] })]);

/** A person's manual journal, waiting for another's approval (D-106); posted, its entry takes this row's id. */
export const manualJournals = radcoreTable('manual_journals', {
  id: id(),
  businessDate: date({ mode: 'string' }).notNull(),
  reason: boundedText({ max: 500 }).notNull(),
  lines: json().notNull(),
  appliedAt: timestamp({ withTimezone: true }),
});

/** Journal entries (ADR-006 §3; ADR-005 §6, §7). Append-only: a correction is a reversal, its lines the original's
 * swapped. One entry per document and kind. `number` is drawn last (RAD-87). Debits equal credits at commit (RA002);
 * the period lock is checked under the lock (RA003). */
export const journalEntries = radcoreTable('journal_entries', {
  id: id(),
  number: text().notNull().unique(),
  kind: text().notNull(),
  ...ledgerDates(),
  // Read as PostgreSQL's text, so a ledger's page key keeps its microseconds (momentKey).
  postedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  sourceTable: text().notNull(),
  sourceId: uuid().notNull(),
  reversesEntryId: uuid().unique(),
  reason: boundedText({ max: 500 }),
  // Set by the database: its lines are written in the same transaction, never added later.
  txId: bigint({ mode: 'number' }).notNull().default(0),
}, (t) => [
  check('ck_journal_entries_kind', sql`${t.kind} in ('opening', 'goods_receipt', 'purchase_bill', 'supplier_return', 'delivery', 'delivery_return', 'invoice', 'credit_note', 'payment_in', 'payment_out', 'expense', 'stock_transfer', 'stock_adjustment', 'job_work', 'revaluation', 'supplier_credit', 'salary_advance', 'payroll', 'payroll_payment', 'statutory_payment', 'tds_deposit', 'transfer', 'manual', 'year_close', 'bank_charge', 'gst_payment', 'gst_settlement', 'unit_swap')`),
  check('ck_journal_entries_source_table', sql`${t.sourceTable} ~ '^[a-z][a-z0-9_]*$' and to_regclass('radcore.' || ${t.sourceTable}) is not null`),
  // A manual journal is its own document and says why; its reversal belongs to the original (RAD-86).
  check('ck_journal_entries_manual', sql`${t.kind} <> 'manual' or (${t.sourceTable} = 'journal_entries' and ${t.reason} is not null
    and (${t.sourceId} = ${t.id} or ${t.sourceId} = ${t.reversesEntryId}))`),
  unique('ux_journal_entries_source').on(t.sourceTable, t.sourceId, t.kind, t.reversesEntryId).nullsNotDistinct(),
  unique('ux_journal_entries_id_kind').on(t.id, t.kind),
  unique('ux_journal_entries_id_kind_date').on(t.id, t.kind, t.businessDate),
  // A reversal keeps the original's kind.
  foreignKey({ name: 'fk_journal_entries_reverses', columns: [t.reversesEntryId, t.kind], foreignColumns: [t.id, t.kind] }),
  foreignKey({ name: 'fk_journal_entries_fy_start', columns: [t.fyStart], foreignColumns: [financialYears.start] }),
  // The day book's keyset page (RAD-160, ADR-009 §13).
  index('ix_journal_entries_business_date').on(t.businessDate, t.postedAt, t.id),
  index('ix_journal_entries_reverses').on(t.reversesEntryId, t.kind),
  index('ix_journal_entries_fy_start').on(t.fyStart),
]);

/** Journal lines (ADR-006 §2, §3; ADR-005 §2, §6, §7), append-only. Each copies its entry's kind and date and its
 * account's control kind through NOT NULL composite foreign keys, so `rule_kind` meets `posting_rules`. */
export const journalLines = radcoreTable('journal_lines', {
  id: id(),
  entryId: uuid().notNull(),
  lineNo: smallint().notNull(),
  entryKind: text().notNull(),
  ...ledgerDates(),
  // Read as PostgreSQL's text, so a ledger's page key keeps its microseconds (momentKey).
  postedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  accountId: uuid().notNull(),
  accountControlKind: text().notNull(),
  ruleKind: text().generatedAlwaysAs(sql`nullif(account_control_kind, 'none')`),
  debit: money().notNull().default('0'),
  credit: money().notNull().default('0'),
  // M5-13, ADR-009 §12: a bank line's candidates are one indexed read by account, amount and date.
  signedAmount: numeric({ precision: 18, scale: 2 }).notNull().generatedAlwaysAs(sql`debit - credit`),
  partyId: uuid(),
  itemId: uuid(),
  locationId: uuid(),
}, (t) => [
  check('ck_journal_lines_line_no', sql`${t.lineNo} > 0`),
  check('ck_journal_lines_one_side', sql`(${t.debit} > 0) <> (${t.credit} > 0)`),
  check('ck_journal_lines_signed_amount', sql`${t.signedAmount} <> 'NaN'`),
  check('ck_journal_lines_party', sql`(${t.accountControlKind} = 'party') = (${t.partyId} is not null)`),
  check('ck_journal_lines_stock', sql`(${t.accountControlKind} = 'stock') = (${t.itemId} is not null and ${t.locationId} is not null)
    and (${t.itemId} is null) = (${t.locationId} is null)`),
  unique('ux_journal_lines_entry_line').on(t.entryId, t.lineNo),
  foreignKey({ name: 'fk_journal_lines_entry', columns: [t.entryId, t.entryKind, t.businessDate],
    foreignColumns: [journalEntries.id, journalEntries.kind, journalEntries.businessDate] }),
  foreignKey({ name: 'fk_journal_lines_account', columns: [t.accountId, t.accountControlKind],
    foreignColumns: [accounts.id, accounts.controlKind] }),
  foreignKey({ name: 'fk_journal_lines_rule', columns: [t.ruleKind, t.entryKind],
    foreignColumns: [postingRules.controlKind, postingRules.entryKind] }),
  foreignKey({ name: 'fk_journal_lines_fy_start', columns: [t.fyStart], foreignColumns: [financialYears.start] }),
  index('ix_journal_lines_account').on(t.accountId, t.accountControlKind),
  index('ix_journal_lines_bank_candidates').on(t.accountId, t.signedAmount, t.businessDate),
  index('ix_journal_lines_entry').on(t.entryId, t.entryKind, t.businessDate),
  index('ix_journal_lines_rule').on(t.ruleKind, t.entryKind),
  index('ix_journal_lines_fy_start').on(t.fyStart),
  index('ix_journal_lines_party_id').on(t.partyId),
  // The ledgers' keyset pages and the aggregates before a page (RAD-160, ADR-009 §13).
  index('ix_journal_lines_account_date').on(t.accountId, t.businessDate, t.postedAt, t.id),
  index('ix_journal_lines_party_date').on(t.partyId, t.businessDate, t.postedAt, t.id).where(isNotNull(t.partyId)),
]);

/** The documents a write touched, each checked once at commit by a deferred trigger (ADR-005 §2); empty between
 * transactions. */
export const pendingDocumentChecks = radcoreTable('pending_document_checks', {
  tableName: text().notNull(),
  documentId: uuid().notNull(),
}, (t) => [primaryKey({ name: 'pk_pending_document_checks', columns: [t.tableName, t.documentId] })]);

/** Parties (M2-11, RAD-90): everyone we sell to or buy from, of one or more kinds. An unregistered party still has a
 * state, for the place of supply (ADR-006 §6). Phone, email and address are pii(), redacted in the audit trail (RAD-40).
 * Switched off, never deleted (ADR-005 §3). */
export const parties = radcoreTable('parties', {
  id: id(),
  name: boundedText({ max: 200 }).notNull(),
  customer: boolean().notNull().default(false),
  dealer: boolean().notNull().default(false),
  franchisee: boolean().notNull().default(false),
  supplier: boolean().notNull().default(false),
  gstin: text(),
  pan: text(),
  composition: boolean().notNull().default(false),
  // A supplier abroad (ADR-010 §4, RAD-153; goods since D-001): every service line it bills is reverse charge, as IGST.
  overseas: boolean().notNull().default(false),
  stateCode: text().notNull(),
  // An overseas supplier's country and the currency it's paid in (D-001); its purchase orders start from the currency.
  country: boundedText({ max: 56 }),
  currency: text(),
  phone: text(),
  email: boundedText({ max: 254 }),
  addressLine1: boundedText({ max: 200 }),
  addressLine2: boundedText({ max: 200 }),
  city: boundedText({ max: 100 }),
  pincode: text(),
  // Where goods go, when it isn't the billing address (RAD-254); all empty means the same.
  shipAddressLine1: boundedText({ max: 200 }),
  shipAddressLine2: boundedText({ max: 200 }),
  shipCity: boundedText({ max: 100 }),
  shipPincode: text(),
  shipStateCode: text(),
  creditDays: smallint(),
  creditLimit: money(),
  active: boolean().notNull().default(true),
  // Seeded and named in code, as accounts are: the Counter customer, `walk_in` (RAD-115).
  systemKey: text().unique(),
  // Two records of one customer merged (RAD-278 D-073): the one kept. This one is then off, and nothing of it is rewritten.
  mergedInto: uuid().references((): AnyPgColumn => parties.id),
}, (t) => [
  index('ix_parties_merged_into').on(t.mergedInto),
  check('ck_parties_merged', sql`${t.mergedInto} is null or (not ${t.active} and ${t.mergedInto} <> ${t.id})`),
  uniqueIndex('ux_parties_gstin').on(t.gstin),
  // GET /parties' filter.phone (RAD-115).
  index('ix_parties_phone').on(t.phone),
  trigramIndex('ix_parties_name_trgm', t.name),
  check('ck_parties_kinds', sql`${t.customer} or ${t.dealer} or ${t.franchisee} or ${t.supplier}`),
  check('ck_parties_gstin', sql`${t.gstin} ~ '^[0-9]{2}[A-Z]{3}[PCHFATBLJG][A-Z][0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'`),
  check('ck_parties_pan', sql`${t.pan} ~ '^[A-Z]{3}[PCHFATBLJG][A-Z][0-9]{4}[A-Z]$'`),
  check('ck_parties_pan_in_gstin', sql`${t.gstin} is null or ${t.pan} is null or substr(${t.gstin}, 3, 10) = ${t.pan}`),
  check('ck_parties_state', sql`${t.stateCode} ~ '^[0-9]{2}$' and (${t.gstin} is null or left(${t.gstin}, 2) = ${t.stateCode})`),
  check('ck_parties_composition', sql`not ${t.composition} or ${t.gstin} is not null`),
  check('ck_parties_overseas', sql`${t.overseas} = (${t.stateCode} = '96') and (not ${t.overseas} or (${t.gstin} is null and ${t.pan} is null
    and not ${t.composition} and ${t.supplier} and not ${t.customer} and not ${t.dealer} and not ${t.franchisee}))`),
  check('ck_parties_abroad', sql`(${t.overseas} or (${t.country} is null and ${t.currency} is null)) and ${t.currency} ~ '^[A-Z]{3}$'`),
  check('ck_parties_phone', sql`${t.phone} ~ '^[+][1-9][0-9]{6,14}$'`),
  check('ck_parties_pincode', sql`${t.pincode} ~ '^[1-9][0-9]{5}$'`),
  check('ck_parties_ship_pincode', sql`${t.shipPincode} ~ '^[1-9][0-9]{5}$'`),
  check('ck_parties_ship_state', sql`${t.shipStateCode} ~ '^[0-9]{2}$' and ${t.shipStateCode} <> '96'`),
  check('ck_parties_ship', sql`num_nulls(${t.shipAddressLine1}, ${t.shipCity}, ${t.shipPincode}, ${t.shipStateCode}) in (0, 4)
    and (${t.shipAddressLine2} is null or ${t.shipAddressLine1} is not null)`),
  check('ck_parties_credit_days', sql`${t.creditDays} between 0 and 365`),
  check('ck_parties_system_key', sql`${t.systemKey} ~ '^[a-z][a-z0-9_]*$'`),
  check('ck_parties_system_active', sql`${t.systemKey} is null or ${t.active}`),
]);

/** Receipts, payments and refunds (M3-12, RAD-116; ADR-007 §1–§5, §8; ADR-006 §6, F8). `amount` is the party's line,
 * gross of any TDS held back; the money account gets the rest. Numbered RV or PV as it posts. */
export const payments = radcoreTable('payments', {
  id: id(), createdAt: createdMoment(),
  kind: text().notNull(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  amount: money().notNull(),
  tds: money().notNull().default('0'),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  refundOfId: uuid().references((): AnyPgColumn => payments.id, { onDelete: 'restrict' }),
  narration: boundedText({ max: 500 }),
  // An approval code, UPI UTR or cheque number, for the bank import (RAD-115). Never card digits: lib-sales refuses them.
  reference: boundedText({ max: 40 }),
  // A refund of a credit (RAD-114); a refund names one source, a receipt or a credit.
  creditTable: text(),
  creditId: uuid(),
  // A receipt held for a document (a booking's advance, RAD-117): refunded only through its service (refundHeld).
  heldForTable: text(),
  heldForId: uuid(),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelEntryId', posted: 'withEntry' }),
}, (t) => [
  check('ck_payments_kind', sql`${t.kind} in ('receipt', 'payment', 'refund')`),
  check('ck_payments_figures', sql`${t.amount} > 0 and ${t.tds} < ${t.amount}`),
  check('ck_payments_refund', sql`(${t.kind} = 'refund') = (${t.refundOfId} is not null or ${t.creditTable} is not null)
    and (${t.refundOfId} is null or ${t.creditTable} is null) and (${t.creditTable} is null) = (${t.creditId} is null)
    and (${t.kind} <> 'refund' or ${t.tds} = 0)`),
  check('ck_payments_held_for', sql`(${t.heldForTable} is null) = (${t.heldForId} is null) and (${t.heldForTable} is null or (${t.kind} = 'receipt'
    and ${t.heldForTable} ~ '^[a-z][a-z0-9_]*$' and to_regclass('radcore.' || ${t.heldForTable}) is not null))`),
  index('ix_payments_party_date').on(t.partyId, t.businessDate),
  index('ix_payments_refund_of').on(t.refundOfId),
  index('ix_payments_account').on(t.accountId),
  index('ix_payments_held_for').on(t.heldForTable, t.heldForId),
  index('ix_payments_credit').on(t.creditTable, t.creditId),
]);

/** A party's account manager (RAD-119): the record-scope owner (ADR-001 §6a) the receivables keys name. Apart from
 * `parties`, so only what reads a balance meets the scope (E7). No row: seen only at `all`. */
export const partyManagers = radcoreTable('party_managers', {
  partyId: uuid().primaryKey().references(() => parties.id, { onDelete: 'restrict' }),
  owner: text().notNull(),
}, (t) => [check('ck_party_managers_owner', sql`${t.owner} ~ '^user:[0-9a-f-]{36}$'`)]);

/** A reminder to a party of what it owes (RAD-119, M3-15), append-only (ADR-005 §7). The person sends it and records it
 * here until WhatsApp sending (M7). */
export const paymentReminders = radcoreTable('payment_reminders', {
  id: id(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  asAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  outstanding: money({ signed: true }).notNull(),
  overdue: money().notNull(),
  oldestDue: date({ mode: 'string' }),
  channel: text().notNull(),
  note: boundedText({ max: 500 }),
  // The link sent with it (RAD-118): its id only, never its token.
  linkId: uuid().references(() => publicLinks.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_payment_reminders_channel', sql`${t.channel} in ('whatsapp', 'phone', 'email', 'in_person')`),
  index('ix_payment_reminders_party').on(t.partyId, t.asAt),
  index('ix_payment_reminders_link').on(t.linkId),
]);

/** A payment applied to a document of one party (M3-12, RAD-116; ADR-005 §7a), its table one `allocatable_documents`
 * lists. Append-only: a reversal undoes exactly one apply, through the composite foreign key. Caps are checked at commit
 * (RA006), the payment's row locked before the document's. */
export const paymentAllocations = radcoreTable('payment_allocations', {
  id: id(),
  paymentId: uuid().notNull().references(() => payments.id, { onDelete: 'restrict' }),
  documentTable: text().notNull(),
  documentId: uuid().notNull(),
  direction: text().notNull(),
  amount: money().notNull(),
  ...ledgerDates(),
  reversesId: uuid().unique('ux_payment_allocations_reverses'),
  reversesDirection: text().generatedAlwaysAs(sql`case when reverses_id is not null then 'apply' end`),
}, (t) => [
  check('ck_payment_allocations_direction', sql`${t.direction} in ('apply', 'reverse')`),
  check('ck_payment_allocations_positive', sql`${t.amount} > 0`),
  check('ck_payment_allocations_reverse', sql`(${t.direction} = 'reverse') = (${t.reversesId} is not null)`),
  unique('ux_payment_allocations_key').on(t.id, t.documentTable, t.documentId, t.paymentId, t.amount, t.direction),
  foreignKey({ name: 'fk_payment_allocations_reverses',
    columns: [t.reversesId, t.documentTable, t.documentId, t.paymentId, t.amount, t.reversesDirection],
    foreignColumns: [t.id, t.documentTable, t.documentId, t.paymentId, t.amount, t.direction] }),
  index('ix_payment_allocations_payment').on(t.paymentId),
  index('ix_payment_allocations_document').on(t.documentTable, t.documentId),
  foreignKey({ name: 'fk_payment_allocations_fy_start', columns: [t.fyStart], foreignColumns: [financialYears.start] }),
  index('ix_payment_allocations_fy_start').on(t.fyStart),
  index('ix_payment_allocations_reverses').on(t.reversesId, t.documentTable, t.documentId, t.paymentId, t.amount, t.reversesDirection),
]);

/** A credit (a credit or debit note) applied to a charge on the same side, of one party (ADR-005 §7a); as above. */
export const creditApplications = radcoreTable('credit_applications', {
  id: id(),
  creditTable: text().notNull(),
  creditId: uuid().notNull(),
  documentTable: text().notNull(),
  documentId: uuid().notNull(),
  direction: text().notNull(),
  amount: money().notNull(),
  ...ledgerDates(),
  reversesId: uuid().unique('ux_credit_applications_reverses'),
  reversesDirection: text().generatedAlwaysAs(sql`case when reverses_id is not null then 'apply' end`),
}, (t) => [
  check('ck_credit_applications_direction', sql`${t.direction} in ('apply', 'reverse')`),
  check('ck_credit_applications_positive', sql`${t.amount} > 0`),
  check('ck_credit_applications_reverse', sql`(${t.direction} = 'reverse') = (${t.reversesId} is not null)`),
  unique('ux_credit_applications_key').on(t.id, t.creditTable, t.creditId, t.documentTable, t.documentId, t.amount, t.direction),
  foreignKey({ name: 'fk_credit_applications_reverses',
    columns: [t.reversesId, t.creditTable, t.creditId, t.documentTable, t.documentId, t.amount, t.reversesDirection],
    foreignColumns: [t.id, t.creditTable, t.creditId, t.documentTable, t.documentId, t.amount, t.direction] }),
  index('ix_credit_applications_credit').on(t.creditTable, t.creditId),
  index('ix_credit_applications_document').on(t.documentTable, t.documentId),
  foreignKey({ name: 'fk_credit_applications_fy_start', columns: [t.fyStart], foreignColumns: [financialYears.start] }),
  index('ix_credit_applications_fy_start').on(t.fyStart),
  index('ix_credit_applications_reverses').on(t.reversesId, t.creditTable, t.creditId, t.documentTable, t.documentId, t.amount,
    t.reversesDirection),
]);
