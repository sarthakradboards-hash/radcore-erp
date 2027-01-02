// Purchase bills (M4-03, RAD-138; ADR-008 §1, §3, §4, §7, §7a, §12, §13; RC-023, RC-056, RC-172), re-exported by
// ../contract.ts. A bill is what a supplier's own invoice says, entered as a draft with its file, then posted: numbered
// PB/YY-YY/NNNNN, clearing Goods Received Not Billed for exactly what it bills, with any price difference to stock or
// cost of goods sold. Each goods line bills a receipt line (and through it a PO line); a bill that comes before the
// goods names PO lines and waits as a draft. A line billed more than purchasing.bill_tolerance_pct above its PO rate,
// or charges above it as a share of the goods, waits for someone else's approval under bills:approve, which posts it.
// Like every contract file it imports only zod, lib-common and other libraries' contract entries (D5).
import {
  cost, dateString, gstinString, idString, listFilter, listInput, listOf, moneyString, paymentStatus, quantityString, READ_TX, reason, sessionContract, unitPriceString,
} from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { textIn } from './orders.ts';

/** A billed rate over a PO rate of 0 (a free item) has no percentage: this stands for it, so a masked line says no more. */
export const FREE_ITEM = 'free';

const status = z.enum(['draft', 'posted', 'cancelled']);
// A bill states the supplier's price: every rate, amount and difference on it is a cost (RAD-232, ADR-001 §7a).
const money = () => cost(moneyString().nullable());
const hsn = () => z.string().regex(/^[0-9]{4}([0-9]{2}){0,2}$/, 'Enter the 4, 6 or 8-digit HSN or SAC code');
/** The supplier's own invoice number, as printed: compared in upper case and trimmed, "/" and "-" kept (ADR-008 §7).
 * Up to 40 characters, as payments.reference: Rule 46's 16 binds a registered supplier's tax invoice, not an
 * unregistered, service or import supplier's bill (the auditor on #361). */
const supplierNumber = () => z.string().trim().min(1, 'Enter the supplier’s invoice number').max(40, 'At most 40 characters');

/** A goods line: the PO line it's for, and once the goods are in, the receipt line it bills; how many, at what rate
 * before tax, as the supplier's bill says. */
const goodsIn = z.object({ kind: z.literal('goods'), poLineId: idString(), receiptLineId: idString().nullable(), qty: quantityString(),
  rate: unitPriceString() });
/** A charge on the goods (freight, packing, insurance): its taxable amount and its HSN or SAC for the tax. It's part of
 * the goods' cost, spread over the goods lines by value. */
const chargeIn = z.object({ kind: z.literal('charge'), charge: z.enum(['freight', 'packing', 'insurance', 'other']),
  description: z.string().trim().min(1).max(100), hsn: hsn(), amount: moneyString(),
  /** Its expense category and one of that category's accounts, both or neither (ADR-009 §2, RAD-152): the category's
   * credit rule, and, on a bill of charges only (a transporter's, say), where it posts. Required there at posting. */
  expenseCategoryId: idString().nullable().optional(), expenseAccountId: idString().nullable().optional(),
  /** Its TDS section (ADR-009 §4): left out, the supplier's default, else its category's; null for none. */
  tdsSectionId: idString().nullable().optional() });
/** A job worker's charge (ADR-008 §11, RAD-142): the job-work receipt line whose made goods it bills, how many, at what
 * rate before tax, and the service's SAC, as the job worker's bill says. */
const jobWorkIn = z.object({ kind: z.literal('job_work'), jobWorkReceiptLineId: idString(), qty: quantityString(), rate: unitPriceString(),
  hsn: hsn(), tdsSectionId: idString().nullable().optional() });
const lineIn = z.discriminatedUnion('kind', [goodsIn, chargeIn, jobWorkIn]);
/** A line's tax, worked out by lib-gst from the bill's own lines at the rates in force on the supplier's invoice date,
 * never at the PO's (RC-056): on read while a draft, stored when posted. */
const lineAmounts = z.object({ gstRate: z.string().nullable(), gstRateSource: z.string().nullable(), taxable: cost(moneyString()), cgst: money(), sgst: money(), igst: money(),
  lineTotal: money(),
  /** A reverse-charge charge's tax by head (ADR-010 §4, RAD-153): ours to pay, not on the supplier's bill, whose own heads
   * are then 0. Null on any other line, and while a draft's tax can't be worked out. */
  reverseCharge: z.object({ cgst: cost(moneyString()), sgst: cost(moneyString()), igst: cost(moneyString()) }).nullable() });
const lineOut = z.discriminatedUnion('kind', [
  goodsIn.extend({ rate: cost(unitPriceString()), id: idString(), lineNo: z.number().int().positive(), itemId: idString(), sku: z.string(), name: z.string(),
    unit: z.string(), poRate: cost(unitPriceString()), poNumber: z.string(),
    /** How far its rate is above its PO line's, in percent (0 at or below it), and whether that's past the tolerance.
     * Null for a free item's line (a PO rate of 0) billed at a price: there's no percentage, and it's past the tolerance. */
    overPoRate: cost(z.string()), overTolerance: z.boolean(), amounts: lineAmounts }),
  chargeIn.extend({ amount: cost(moneyString()), id: idString(), lineNo: z.number().int().positive(), amounts: lineAmounts }),
  /** Its made item, the receipt's number and charge rate, and how far its rate is above that, as a goods line's is above
   * its PO's. Those four are null for a reader who can't see the job-work receipt (stock:read, by its maker). */
  jobWorkIn.extend({ rate: cost(unitPriceString()), id: idString(), lineNo: z.number().int().positive(), itemId: idString(), sku: z.string(), name: z.string(),
    unit: z.string(), chargeRate: unitPriceString().nullable(), receiptNumber: z.string().nullable(), overChargeRate: cost(z.string().nullable()),
    overTolerance: z.boolean().nullable(), amounts: lineAmounts }),
]);
const lines = () => z.array(lineIn).min(1, 'Add at least one line').max(200, 'At most 200 lines');
/** The bill's totals, to the rupee, with `note` saying what's missing while a draft's tax can't be worked out. */
const amounts = z.object({ placeOfSupply: z.string().nullable(), taxable: cost(moneyString()), cgst: money(), sgst: money(), igst: money(),
  roundOff: cost(z.string().nullable()), total: money(), note: z.string().nullable(),
  /** What the bill owes under reverse charge, by head (ADR-010 §4): the charges' reverseCharge summed, null when none.
   * Not in `total`, the supplier's: ours to pay at the month's settlement. */
  reverseCharge: z.object({ cgst: cost(moneyString()), sgst: cost(moneyString()), igst: cost(moneyString()) }).nullable() });
const header = z.object({
  id: idString(), number: z.string().nullable(), supplierId: idString(), supplierName: z.string(), businessDate: dateString(), status,
  supplierInvoiceNumber: z.string(), supplierInvoiceDate: dateString(), total: money(),
  /** Whether a request for its approval is waiting: a line or the charges past the tolerance. */
  awaitingApproval: z.boolean(),
  /** What's still to pay on a posted bill: its total less the payments allocated and debit notes applied to it (ADR-008
   * §7, ADR-005 §7a). Null while a draft, and for a cancelled bill (RAD-143, the architect). */
  open: money(),
});
/** A list's row: `paymentStatus` is null for a draft or cancelled bill (RAD-223). */
const listRow = header.extend({ paymentStatus: paymentStatus().nullable() });
const ref = () => z.object({ id: idString(), number: z.string() });
const bill = header.extend({
  /** As a list row's (RAD-223): null for a draft or cancelled bill. */
  paymentStatus: paymentStatus().nullable(),
  /** The GSTIN as printed on the supplier's bill: the party's own, or none for an unregistered supplier. */
  supplierGstin: gstinString().nullable(),
  /** The total the supplier's bill states, which posting holds the worked-out total to within the round-off. */
  statedTotal: cost(moneyString()),
  /** The supplier's bill itself (file kind purchase_bill); a bill posts only with it (RC-172). */
  fileId: idString().nullable(),
  notes: z.string().nullable(), amounts, lines: z.array(lineOut), texts: z.array(textIn),
  /** The TDS held back at posting (0 for a draft); the bill owes its total less it (RAD-158). */
  tds: cost(moneyString()),
  /** What the bill's page opens (RAD-278): its goods lines' purchase orders and receipts within the caller's
   * purchasing:read scope, and the payments applied to it for one who reads payments. */
  orders: z.array(ref()), receipts: z.array(ref()), payments: z.array(ref()),
  /** Whether the charges, as a share of the goods' value, are past the tolerance. */
  chargesOverTolerance: z.boolean(),
  cancelReason: z.string().nullable(),
});
const billShape = z.object({ supplierId: idString(), businessDate: dateString(), supplierInvoiceNumber: supplierNumber(),
  supplierInvoiceDate: dateString(), supplierGstin: gstinString().nullable(), statedTotal: moneyString(), fileId: idString().nullable(),
  notes: z.string().trim().max(500).nullable(), lines: lines(), texts: z.array(textIn).max(50, 'At most 50 sections and notes').optional() });
/** The supplier's invoice date is theirs: before the bill's own date or on it, never after (ADR-008 §4). */
const supplierDated = <T extends z.ZodType<{ businessDate: string; supplierInvoiceDate: string }>>(s: T) =>
  s.refine((b) => b.supplierInvoiceDate <= b.businessDate, { path: ['supplierInvoiceDate'], message: 'On or before the bill’s own date' });

// What a draft's save can refuse: its dates, its supplier and GSTIN, its lines' PO and receipt lines, its file (lib-platform's
// readyFile: another kind, still being checked, or refused), and its status.
const DRAFT_ERRORS = ['cost_read_needed', 'date_in_future', 'supplier_date_after_bill', 'unknown_party', 'not_a_supplier', 'overseas_services_only', 'gstin_mismatch',
  'unknown_po_line', 'po_not_placed', 'other_supplier', 'unknown_receipt_line', 'receipt_not_posted', 'not_this_po_line',
  'quantity_too_precise', 'wrong_file_kind', 'not_ready', 'upload_refused', 'duplicate_bill', 'wrong_status', 'not_in_category', 'category_inactive', 'unknown_section'] as const;
// What posting adds: the dates (ADR-008 §4), the file, the duplicate, the three-way match, the tax and stated total, the
// approved version still holding, and the series.
const POST_ERRORS = [...DRAFT_ERRORS, 'year_not_open', 'period_locked', 'month_filed', 'date_before_source', 'bill_file_required', 'goods_not_received',
  'over_received', 'no_gst_rate', 'company_profile_incomplete', 'total_mismatch', 'stated_total_needed', 'rcm_bill_has_tax', 'nothing_to_revalue', 'account_inactive', 'version_changed', 'series_full', 'charge_needs_category', 'tds_overseas', 'no_tds_rate', 'tds_payee_mismatch'] as const;
// The duplicate check is the database's: a partial unique index on (party, the invoice's financial year, its key) over
// every bill that isn't cancelled, drafts too (ADR-008 §7), so a draft's save meets it as posting does.
const BILL_DB_ERRORS = {
  '23505:ux_purchase_bills_supplier_invoice': { code: 'duplicate_bill', message: 'This supplier’s bill with that number is already entered for that year' },
  '23503:purchase_bill_lines_tds_section_id_tds_sections_id_fk': { code: 'unknown_section', message: 'There is no such TDS section' },
} as const;
/** What posting answers: posted (with its number), or waiting for approval (with the request's id and the version hash
 * it was asked for), when a line or the charges are past the tolerance. */
const posted = z.object({ status: z.enum(['posted', 'pending_approval']), number: z.string().nullable(), approvalId: idString().nullable(),
  versionHash: z.string().nullable() });

/** Purchase bills, newest first, a page at a time; the principal's own where that's their scope. */
export const listPurchaseBills = sessionContract('GET', '/purchasing/bills', 'purchasing:read', {
  // `open`: only posted bills with something still to pay, for applying a payment out to them (RAD-143).
  input: listInput(z.object({ ...listFilter, status: status.optional(), supplierId: idString().optional(), orderId: idString().optional(), receiptId: idString().optional(), open: z.literal(true).optional(), paymentStatus: paymentStatus().optional() })),
  output: listOf(listRow),
});
/** One purchase bill, with its lines, how each stands against its PO rate, and its amounts. */
export const getPurchaseBill = sessionContract('GET', '/purchasing/bills/:id', 'purchasing:read', {
  input: z.object({ id: idString() }), output: bill,
});
/** What a draft with these lines would work out at (RAD-277), before it's saved: the same working as a saved draft's read,
 * so the form never adds money up itself. Read only. A line needs only what its tax is worked from. */
export const previewPurchaseBill = sessionContract('POST', '/purchasing/bills/preview', 'bills:write', {
  tx: READ_TX,
  input: billShape.pick({ supplierId: true, supplierInvoiceDate: true }).extend({ statedTotal: moneyString().optional(), lines: z.array(z.discriminatedUnion('kind', [
    goodsIn.pick({ kind: true, poLineId: true, qty: true, rate: true }), chargeIn.pick({ kind: true, hsn: true, amount: true, expenseCategoryId: true, expenseAccountId: true }),
    jobWorkIn.pick({ kind: true, qty: true, rate: true, hsn: true })])).min(1).max(200) }),
  // `mismatch`: what posting would say of the typed total; `beforeTds`: a service line has a TDS section, so less may be owed.
  output: z.object({ amounts, lines: z.array(lineAmounts), mismatch: z.string().nullable(), beforeTds: z.boolean() }),
  errors: ['cost_read_needed', 'unknown_party', 'not_a_supplier', 'unknown_po_line'],
});
/** A new draft bill. */
export const createPurchaseBill = sessionContract('POST', '/purchasing/bills', 'bills:write', {
  input: supplierDated(billShape), output: z.object({ id: idString() }), errors: [...DRAFT_ERRORS], dbErrors: BILL_DB_ERRORS,
});
/** A draft rewritten whole: its receipt lines named once the goods are in, its file attached. */
export const updatePurchaseBill = sessionContract('PUT', '/purchasing/bills/:id', 'bills:write', {
  input: supplierDated(billShape.extend({ id: idString() })), output: z.object({}), errors: [...DRAFT_ERRORS], dbErrors: BILL_DB_ERRORS,
});
/** A draft thrown away: any request for its approval is closed first. */
export const deletePurchaseBill = sessionContract('DELETE', '/purchasing/bills/:id', 'bills:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});
/** Posts a draft: at once within the tolerance, else by asking for approval. */
export const postPurchaseBill = sessionContract('POST', '/purchasing/bills/:id/post', 'bills:write', {
  input: z.object({ id: idString() }), output: posted, errors: [...POST_ERRORS], dbErrors: BILL_DB_ERRORS,
});
/** The bills' approval routes (RAD-38): someone other than the poster, holding bills:approve, decides, and approving
 * posts it. Approving re-checks what can change while the request waits: the draft's status, its dates against the year
 * and the period lock, the supplier still one we buy from with the same GSTIN, the receipt lines still unbilled, the
 * tax, the duplicate, and the series. */
export const purchaseBillApproval = approvalContracts('purchase-bill', 'bills:approve',
  ['cost_read_needed', 'wrong_status', 'year_not_open', 'period_locked', 'month_filed', 'date_before_source', 'not_a_supplier', 'gstin_mismatch', 'over_received',
    'receipt_not_posted', 'duplicate_bill', 'goods_not_received', 'bill_file_required', 'not_this_po_line', 'unknown_receipt_line',
    'nothing_to_revalue', 'account_inactive', 'not_in_category', 'category_inactive', 'tds_overseas', 'no_tds_rate', 'tds_payee_mismatch', 'unknown_section', 'overseas_services_only',
    'no_gst_rate', 'company_profile_incomplete', 'total_mismatch', 'stated_total_needed', 'rcm_bill_has_tax', 'series_full'], BILL_DB_ERRORS, ['cost_read_needed']);
/** Cancels a posted bill by a mirror entry dated `businessDate`, with the reason: only while nothing is applied to it
 * and no supplier return has debited it. */
export const cancelPurchaseBill = sessionContract('POST', '/purchasing/bills/:id/cancel', 'bills:write', {
  input: z.object({ id: idString(), businessDate: dateString(), reason: reason() }), output: z.object({}),
  errors: ['wrong_status', 'date_before_source', 'date_in_future', 'year_not_open', 'period_locked', 'month_filed', 'still_applied', 'bill_returned', 'tds_deposited',
    'nothing_to_revalue', 'account_inactive'],
  dbErrors: { 'RA006:document_still_applied': { code: 'still_applied', message: 'Payments or debit notes are still applied to this bill: reverse them first' } },
});
