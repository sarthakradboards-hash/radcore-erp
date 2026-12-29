// Vyapar's open documents (M5-17, RAD-166; ADR-009 §14, RC-120): each unpaid invoice and purchase bill, and each party's
// unapplied money, brought in once, posted at once and never changed. `total` is the amount still unpaid (a charge) or
// unapplied (a credit), which payments and credits apply against (allocatable_documents, ADR-005 §7a). Their numbers
// are Vyapar's own, so they draw from no series of ours. SQL zone (ADR-002 §3): `sql` only as a CHECK's argument or a
// generated column.
import { sql } from 'drizzle-orm';
import { check, date, index, smallint, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, money, percent, radcoreTable } from '../columns.ts';
import { journalEntries, parties } from './tables.ts';

const openingColumns = () => ({
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('posted'),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  // The day before the cut-over, which its opening entry is dated (ADR-009 §14).
  businessDate: date({ mode: 'string' }).notNull(),
  number: boundedText({ max: 40 }).notNull(),
  documentDate: date({ mode: 'string' }).notNull(),
  total: money().notNull(),
  // Set by its posting, in the same save.
  postedEntryId: uuid().references((): AnyPgColumn => journalEntries.id, { onDelete: 'restrict' }),
});
/** A charge's own: what an ordinary invoice or bill carries. Its number is unique for the financial year of its date, as
 * compared in ADR-008 §7 (upper case, trimmed). */
const chargeColumns = () => ({
  ...openingColumns(),
  numberKey: text().notNull().generatedAlwaysAs(sql`upper(btrim(number))`),
  documentFy: date({ mode: 'string' }).notNull()
    .generatedAlwaysAs(sql`make_date(extract(year from document_date)::int - (extract(month from document_date) < 4)::int, 4, 1)`),
  dueDate: date({ mode: 'string' }).notNull(),
  placeOfSupply: text().notNull(),
});
type ChargeColumns = Record<'status' | 'total' | 'number' | 'placeOfSupply' | 'partyId' | 'postedEntryId', AnyPgColumn>;
type CreditColumns = Record<'status' | 'total' | 'number' | 'partyId' | 'postedEntryId', AnyPgColumn>;
const openingChecks = (name: string, t: CreditColumns) => [
  check(`ck_${name}_status`, sql`${t.status} = 'posted'`),
  check(`ck_${name}_total_above_zero`, sql`${t.total} > 0`),
  check(`ck_${name}_number_given`, sql`btrim(${t.number}) <> ''`),
  index(`ix_${name}_party`).on(t.partyId),
  index(`ix_${name}_entry`).on(t.postedEntryId),
];
const chargeChecks = (name: string, t: ChargeColumns) => [
  ...openingChecks(name, t),
  check(`ck_${name}_place`, sql`${t.placeOfSupply} ~ '^[0-9]{2}$'`),
];

export const openingInvoices = radcoreTable('opening_invoices', chargeColumns(), (t) => [
  ...chargeChecks('opening_invoices', t),
  uniqueIndex('ux_opening_invoices_number').on(t.documentFy, t.numberKey),
]);
export const openingBills = radcoreTable('opening_bills', chargeColumns(), (t) => [
  ...chargeChecks('opening_bills', t),
  uniqueIndex('ux_opening_bills_number').on(t.partyId, t.documentFy, t.numberKey),
]);

/** One summary line per GST rate, as Vyapar billed it: a credit note against the document stays within it. */
const lineColumns = () => ({
  id: id(), createdAt: createdMoment(),
  lineNo: smallint().notNull(),
  gstRate: percent().notNull(),
  taxable: money().notNull(),
  tax: money().notNull(),
});
export const openingInvoiceLines = radcoreTable('opening_invoice_lines', {
  ...lineColumns(), documentId: uuid().notNull().references(() => openingInvoices.id, { onDelete: 'restrict' }),
}, (t) => [uniqueIndex('ux_opening_invoice_lines_rate').on(t.documentId, t.gstRate)]);
export const openingBillLines = radcoreTable('opening_bill_lines', {
  ...lineColumns(), documentId: uuid().notNull().references(() => openingBills.id, { onDelete: 'restrict' }),
}, (t) => [uniqueIndex('ux_opening_bill_lines_rate').on(t.documentId, t.gstRate)]);

/** A customer's money not yet applied (an advance, a booking deposit, a note), and a supplier's. */
export const openingReceipts = radcoreTable('opening_receipts', openingColumns(), (t) => openingChecks('opening_receipts', t));
export const openingPayments = radcoreTable('opening_payments', openingColumns(), (t) => openingChecks('opening_payments', t));
