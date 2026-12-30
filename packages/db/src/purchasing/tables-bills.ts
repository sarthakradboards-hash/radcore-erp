// Purchase bills (M4-03, RAD-138; ADR-008 §1, §2, §7): a supplier's own invoice, entered as a draft with its file and
// posted against what was ordered and received, with ADR-008 §2's two generic guards. Its tax is worked out on read
// while a draft and stored when it's posted.
import { isNull, sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, numeric, smallint, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { expenseCategoryAccounts } from '../accounts/tables-expenses.ts';
import { tdsSections } from '../accounts/tables-tds.ts';
import { journalEntries, parties } from '../accounts/tables.ts';
import { boundedText, createdMoment, frozenLine, frozenTotals, id, money, postingColumns, qty, radcoreTable, textColumns, unitPrice } from '../columns.ts';
import { files } from '../platform/tables.ts';
import { jobWorkReceiptLines } from '../stock/tables-job-work.ts';
import { items } from '../stock/tables.ts';
import { purchaseOrderLines } from './tables-orders.ts';
import { goodsReceiptLines } from './tables-receipts.ts';

/** The CHECKs a text row holds: its kind, its length by kind (a section's 100, a note's 500) and its place (RAD-228). */
const textChecks = (table: string, t: { afterLine: AnyPgColumn; seq: AnyPgColumn; kind: AnyPgColumn; text: AnyPgColumn }) => [
  check(`ck_${table}_kind`, sql`${t.kind} in ('section', 'note') and char_length(${t.text}) between 1 and case ${t.kind} when 'section' then 100 else 500 end`),
  check(`ck_${table}_place`, sql`${t.afterLine} >= 0 and ${t.seq} >= 0`),
];
/** A purchase bill (ADR-008 §7). The supplier's invoice number is unique per supplier and financial year (Rule 46),
 * upper-cased and trimmed, over every bill not cancelled, drafts too. Its owner is its maker (`created_by`). */
export const purchaseBills = radcoreTable('purchase_bills', {
  id: id(), createdAt: createdMoment(),
  number: text().unique(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  status: text().notNull().default('draft'),
  supplierInvoiceNumber: boundedText({ max: 40 }).notNull(),
  supplierInvoiceKey: text().notNull().generatedAlwaysAs(sql`upper(btrim(supplier_invoice_number))`),
  supplierInvoiceDate: date({ mode: 'string' }).notNull(),
  supplierInvoiceFy: date({ mode: 'string' }).notNull()
    .generatedAlwaysAs(sql`make_date(extract(year from supplier_invoice_date)::int - (extract(month from supplier_invoice_date) < 4)::int, 4, 1)`),
  // As printed on the supplier's bill; none for an unregistered supplier.
  supplierGstin: text(),
  // Whether the supplier was overseas when this posted, for 3B's 4(A)(2) (RAD-268).
  overseas: boolean().notNull().default(false),
  // Posting holds the worked-out total to it within the round-off.
  statedTotal: money().notNull(),
  // The supplier's bill itself: a bill posts only with it (RC-172).
  fileId: uuid().references(() => files.id, { onDelete: 'restrict' }),
  notes: boundedText({ max: 500 }),
  ...frozenTotals(),
  // The TDS held back at posting (ADR-009 §4, RAD-158); allocations read `owed` (the architect on RAD-158).
  tds: money().notNull().default('0'),
  owed: numeric({ precision: 18, scale: 2 }).generatedAlwaysAs(sql`total - tds`),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelEntryId', posted: 'own' }),
}, (t) => [
  // Statuses as lib-common's PURCHASE_BILL_STATUSES (tools/purchase-bills.test.ts). Posted, it has its number and tax.
  check('ck_purchase_bills_posted', sql`(${t.status} = 'draft') = (${t.number} is null) and (${t.status} = 'draft') = (${t.total} is null)`),
  check('ck_purchase_bills_frozen', sql`num_nulls(${t.placeOfSupply}, ${t.taxable}, ${t.cgst}, ${t.sgst}, ${t.igst}, ${t.roundOff}, ${t.total}) in (0, 7)
    and coalesce(${t.placeOfSupply}, '00') ~ '^[0-9]{2}$'`),
  check('ck_purchase_bills_owed', sql`${t.owed} >= 0 and ${t.owed} <> 'NaN'`),
  check('ck_purchase_bills_tds_within', sql`${t.total} is null and ${t.tds} = 0 or ${t.tds} <= ${t.total}`),
  check('ck_purchase_bills_identity', sql`${t.total} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst} + ${t.roundOff}
    and abs(${t.roundOff}) < 1 and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  // ADR-008 §4.
  check('ck_purchase_bills_supplier_date', sql`${t.supplierInvoiceDate} <= ${t.businessDate}`),
  check('ck_purchase_bills_supplier_gstin', sql`${t.supplierGstin} is null or ${t.supplierGstin} ~ '^[0-9]{2}[A-Z0-9]{13}$'`),
  check('ck_purchase_bills_supplier_number', sql`btrim(${t.supplierInvoiceNumber}) <> ''`),
  // Not cancelled: no cancel entry (ck_purchase_bills_cancelled).
  uniqueIndex('ux_purchase_bills_supplier_invoice').on(t.partyId, t.supplierInvoiceFy, t.supplierInvoiceKey).where(isNull(t.cancelEntryId)),
  index('ix_purchase_bills_party').on(t.partyId),
  index('ix_purchase_bills_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_purchase_bills_file').on(t.fileId),
]);

/** A bill's sections and notes (RAD-228): fixed once it posts, as its lines are (guard_document_line). */
export const purchaseBillTexts = radcoreTable('purchase_bill_texts', {
  ...textColumns(),
  billId: uuid().notNull().references((): AnyPgColumn => purchaseBills.id, { onDelete: 'cascade' }),
}, (t) => [...textChecks('purchase_bill_texts', t), uniqueIndex('ux_purchase_bill_texts_place').on(t.billId, t.afterLine, t.seq)]);

/** A bill's line (ADR-008 §7): goods on a PO line, a charge spread over the goods (freight, packing, insurance), or a
 * job worker's charge on a job-work receipt line (RAD-142). */
export const purchaseBillLines = radcoreTable('purchase_bill_lines', {
  id: id(),
  billId: uuid().notNull().references((): AnyPgColumn => purchaseBills.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  kind: text().notNull(),
  poLineId: uuid().references(() => purchaseOrderLines.id, { onDelete: 'restrict' }),
  // Null while the bill has come before the goods (M4-02); posting needs it.
  receiptLineId: uuid().references(() => goodsReceiptLines.id, { onDelete: 'restrict' }),
  // ADR-008 §11, RAD-142.
  jobWorkReceiptLineId: uuid(),
  itemId: uuid().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }),
  rate: unitPrice(),
  charge: text(),
  description: boundedText({ max: 100 }),
  hsn: text(),
  amount: money(),
  // How much of the quantity its price difference went to stock for (ADR-006 §4's q): a cancel takes that share back by
  // the same split (the architect on RAD-138).
  revaluedQty: qty(),
  // What posting cleared of GRNI, and of Job Work Charges to be Billed, for the books check (ADR-006 §7, RAD-95).
  grniValue: money(),
  jwcbValue: money(),
  ...frozenLine(),
  // The input credit posting claimed, or why none (ADR-009 §2, RAD-139), for 3B. Null on a draft and before RAD-139.
  creditCgst: money(), creditSgst: money(), creditIgst: money(), creditReason: text(),
  // A reverse-charge line's tax, which we owe (ADR-010 §4, RAD-153): its own heads are 0.
  rcmCgst: money(), rcmSgst: money(), rcmIgst: money(),
  // A charge's expense category and account (ADR-009 §2, RAD-152): whether its credit is blocked, and, on a bill of
  // charges only, where it posts (charge_needs_category).
  expenseCategoryId: uuid(), expenseAccountId: uuid(),
  // ADR-009 §4, RAD-158.
  tdsSectionId: uuid().references(() => tdsSections.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_purchase_bill_lines_tds_section', sql`${t.tdsSectionId} is null or ${t.kind} in ('charge', 'job_work')`),
  index('ix_purchase_bill_lines_tds_section').on(t.tdsSectionId),
  check('ck_purchase_bill_lines_rcm', sql`num_nulls(${t.rcmCgst}, ${t.rcmSgst}, ${t.rcmIgst}) in (0, 3) and (${t.rcmCgst} is null
    or (${t.kind} = 'charge' and ${t.gstRate} is not null and ${t.cgst} = 0 and ${t.sgst} = 0 and ${t.igst} = 0
      and ${t.rcmCgst} = ${t.rcmSgst} and (${t.rcmIgst} = 0 or ${t.rcmCgst} = 0)))`),
  check('ck_purchase_bill_lines_expense_category', sql`num_nulls(${t.expenseCategoryId}, ${t.expenseAccountId}) in (0, 2)
    and (${t.expenseCategoryId} is null or ${t.kind} = 'charge')`),
  index('ix_purchase_bill_lines_expense_category').on(t.expenseCategoryId, t.expenseAccountId),
  foreignKey({ name: 'fk_purchase_bill_lines_expense_category', columns: [t.expenseCategoryId, t.expenseAccountId],
    foreignColumns: [expenseCategoryAccounts.categoryId, expenseCategoryAccounts.accountId] }).onDelete('restrict'),
  check('ck_purchase_bill_lines_credit', sql`num_nulls(${t.creditCgst}, ${t.creditSgst}, ${t.creditIgst}) in (0, 3)
    and (${t.creditCgst} is null or ${t.gstRate} is not null) and (${t.creditReason} is null or ${t.creditCgst} is not null)`),
  // All the line's tax (a reverse-charge line's, the tax we owe), or none and why.
  check('ck_purchase_bill_lines_credit_whole', sql`${t.creditCgst} is null
    or (${t.creditReason} is null and ${t.creditCgst} = coalesce(${t.rcmCgst}, ${t.cgst}) and ${t.creditSgst} = coalesce(${t.rcmSgst}, ${t.sgst})
      and ${t.creditIgst} = coalesce(${t.rcmIgst}, ${t.igst}))
    or (${t.creditReason} in ('supplier_kind', 'blocked', 'state', 'time_barred') and ${t.creditCgst} = 0 and ${t.creditSgst} = 0 and ${t.creditIgst} = 0)`),
  check('ck_purchase_bill_lines_kind', sql`${t.kind} in ('goods', 'charge', 'job_work')`),
  check('ck_purchase_bill_lines_goods', sql`(${t.kind} = 'goods') = (${t.poLineId} is not null and ${t.itemId} is not null and ${t.qty} is not null
    and ${t.rate} is not null) and (${t.kind} = 'charge') = (${t.charge} is not null and ${t.description} is not null and ${t.hsn} is not null
    and ${t.amount} is not null)`),
  check('ck_purchase_bill_lines_receipt', sql`${t.receiptLineId} is null or ${t.kind} = 'goods'`),
  check('ck_purchase_bill_lines_grni', sql`${t.grniValue} is null or ${t.receiptLineId} is not null`),
  // Each line names one source at most (the architect on RAD-142).
  check('ck_purchase_bill_lines_job_work', sql`(${t.kind} = 'job_work') = (${t.jobWorkReceiptLineId} is not null and ${t.itemId} is not null
    and ${t.qty} is not null and ${t.rate} is not null and ${t.hsn} is not null)`),
  check('ck_purchase_bill_lines_one_source', sql`num_nonnulls(${t.receiptLineId}, ${t.jobWorkReceiptLineId}) <= 1`),
  check('ck_purchase_bill_lines_jwcb', sql`${t.jwcbValue} is null or ${t.jobWorkReceiptLineId} is not null`),
  check('ck_purchase_bill_lines_charge', sql`${t.charge} is null or ${t.charge} in ('freight', 'packing', 'insurance', 'other')`),
  check('ck_purchase_bill_lines_hsn', sql`${t.hsn} is null or ${t.hsn} ~ '^[0-9]{4}([0-9]{2}){0,2}$'`),
  check('ck_purchase_bill_lines_frozen', sql`num_nulls(${t.gstRate}, ${t.gstRateSource}, ${t.taxable}, ${t.cgst}, ${t.sgst}, ${t.igst},
    ${t.lineTotal}) in (0, 7)`),
  check('ck_purchase_bill_lines_identity', sql`${t.lineTotal} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst}
    and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  uniqueIndex('ux_purchase_bill_lines_line').on(t.billId, t.lineNo),
  index('ix_purchase_bill_lines_po_line').on(t.poLineId),
  index('ix_purchase_bill_lines_receipt_line').on(t.receiptLineId),
  index('ix_purchase_bill_lines_job_work_line').on(t.jobWorkReceiptLineId),
  // Named, as the generated name runs past 63 bytes.
  foreignKey({ name: 'fk_purchase_bill_lines_job_work_line', columns: [t.jobWorkReceiptLineId], foreignColumns: [jobWorkReceiptLines.id] })
    .onDelete('restrict'),
  index('ix_purchase_bill_lines_item').on(t.itemId),
]);
