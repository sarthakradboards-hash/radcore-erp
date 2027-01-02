// Invoices (M3-09, RAD-113; ADR-007 §1–§4, §7, §9; ADR-006 §6, F6, F7), re-exported by ../contract.ts. An invoice bills
// a party's posted deliveries' lines, all or part, at their order lines' rates unless the person sets another. Posting
// freezes the issuer and buyer, copies each line's GST rate and source, posts Debtors, Sales, Output GST, the round-off
// and the goods' cost from GDNI to COGS, and draws its number (INV) last. Like every contract file it imports only zod,
// lib-common and other libraries' contract entries (D5).
import {
  listFilter, cost, dateString, gstinString, idString, listInput, listOf, momentString, moneyString, paymentStatus, percentString, pii, piiRecord, principalOut, quantityString, reason, sessionContract,
  unitPriceString,
} from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { agentOut, textIn } from './documents.ts';

const status = z.enum(['draft', 'posted', 'cancelled']);
const text = (max: number) => z.string().trim().min(1).max(max);

/** A line bills some of a posted delivery line; its rate and discount are the order line's unless set here. */
const lineIn = z.object({ deliveryLineId: idString(), qty: quantityString(), rate: unitPriceString().optional(),
  discountPercent: percentString({ max: '100' }).optional() });
const invoiceIn = z.object({ partyId: idString(), businessDate: dateString(), notes: z.string().trim().max(500).nullable(),
  lines: z.array(lineIn).min(1, 'Add at least one line').max(200, 'At most 200 lines'),
  /** Sections and notes among the lines (RAD-228); none of them is billed. */
  texts: z.array(textIn).max(50, 'At most 50 sections and notes').optional(),
  /** Who earns commission (D-055): null for nobody; left out, a new draft takes its orders' and a change keeps its own. */
  agentId: idString().nullable().optional() });

const money = () => moneyString();
const posted = {
  hsn: z.string().nullable(), gstRate: z.string().nullable(), gstRateSource: z.string().nullable(), taxable: money().nullable(),
  cgst: money().nullable(), sgst: money().nullable(), igst: money().nullable(), cessAdValorem: money(),
  cessPerUnitAmount: money(), lineTotal: money().nullable(), cost: cost(money().nullable()), deliveryTaxable: money().nullable(),
  deliveryGst: money().nullable(),
};
// A line with its item's SKU and name (RAD-125's screens), and the worst condition of the units it bills when they
// aren't all new: read as they stand while a draft, carried once posted (the architect on RAD-112).
const line = z.object({ id: idString(), lineNo: z.number().int().positive(), deliveryLineId: idString(), itemId: idString(),
  sku: z.string(), name: z.string(), qty: quantityString(), rate: unitPriceString(), discountPercent: z.string(), ...posted,
  unitCondition: z.enum(['demo', 'used', 'damaged']).nullable(),
  /** The units it bills with their chassis numbers, worded as the printout words them (D-015); null when it names none. */
  serialText: z.string().nullable(),
  // For a credit note's goods back (ui-2 on #298): the batches the line's goods left in, as delivered, and its units still
  // out with the batch each left in; goods back name batches and serials from these.
  goods: z.object({ batches: z.array(z.object({ batchId: idString().nullable(), batchNo: z.string().nullable(), qty: quantityString() })),
    units: z.array(z.object({ serialNo: z.string(), batchId: idString().nullable() })) }) });
const header = z.object({
  id: idString(), number: z.string().nullable(), partyId: idString(), partyName: z.string(), businessDate: dateString(), dueDate: dateString().nullable(), status,
  notes: z.string().nullable(), total: money(),
});
/** A list's row: `paymentStatus` is null for a draft or cancelled invoice (RAD-223). */
const listRow = header.extend({ paymentStatus: paymentStatus().nullable(),
  /** What its posted credit notes have credited, GST included (D-038): a paid invoice stays Paid, so it's said apart. */
  credited: moneyString(),
  /** Nothing is left to credit: judged before tax, as each note's total is rounded to a rupee of its own. */
  fullyCredited: z.boolean() });
// The buyer's and ship-to addresses are personal data, as on the party (RAD-40): shown to whoever sees a party's contact
// details (parties:contact) or holds pii:read, and a look at them is logged against the invoice.
const invoice = piiRecord('invoices', header.extend({
  /** Why a draft's tax can't be worked out yet, as on a quote; null otherwise (RAD-277). */
  note: z.string().nullable(),
  /** As a list row's (RAD-223): null for a draft or cancelled invoice. */
  paymentStatus: paymentStatus().nullable(),
  /** As a list row's, with the posted notes themselves (D-038). */
  credited: moneyString(), fullyCredited: z.boolean(), creditNotes: z.array(z.object({ id: idString(), number: z.string() })),
  texts: z.array(textIn),
  /** When it was last emailed to the party and by whom (RAD-263), never the address; null if it never was. */
  emailedAt: momentString().nullable(), emailedBy: principalOut.nullable(),
  approvedBy: z.object({ id: idString(), number: z.string() }).nullable(),
  /** The deliveries it bills and their orders, in the deliveries' number order; only those within sales:read's scope. */
  deliveries: z.array(z.object({ id: idString(), number: z.string(), orderId: idString(), orderNumber: z.string() })),
  shipTo: z.object({ name: z.string(), address: pii(z.string()), stateCode: z.string() }).nullable(),
  issuer: z.object({ legalName: z.string(), gstin: z.string(), addressLine1: z.string(), addressLine2: z.string().nullable(),
    city: z.string(), pincode: z.string(), stateCode: z.string() }).nullable(),
  /** The buyer GSTIN its last amendment gave it (ADR-010 §5), shown as "Amended"; the frozen `buyer` stays as issued. */
  amendedGstin: z.string().nullable(),
  agent: agentOut,
  buyer: z.object({ name: z.string(), gstin: z.string().nullable(), addressLine1: pii(z.string().nullable()),
    addressLine2: pii(z.string().nullable()), city: pii(z.string().nullable()), pincode: pii(z.string().nullable()),
    stateCode: z.string() }).nullable(),
  placeOfSupply: z.string().nullable(),
  taxable: money(), cgst: money(), sgst: money(), igst: money(), cess: money(), roundOff: z.string(),
  // Its e-invoice, once entered (ADR-010 §12): null before; `cancelledAt` once its IRN is cancelled on the portal.
  eInvoice: z.object({ irn: z.string(), ackNumber: z.string(), ackDate: dateString(), qr: z.string(), cancelledAt: z.string().nullable() }).nullable(),
  /** The receipts applied to it, for who may read payments; empty for anyone else (RAD-277). */
  receipts: z.array(z.object({ id: idString(), number: z.string() })),
  lines: z.array(line),
}), { seenWith: 'parties:contact' });

// The refusals a draft shares: its date (§4), its lines, its party and its status.
const DRAFT_ERRORS = ['date_in_future', 'date_before_source', 'invoice_too_late', 'wrong_status', 'not_on_source', 'over_quantity',
  'quantity_too_precise', 'unknown_party', 'not_a_customer', 'other_party', 'use_job',
  // Its deliveries' orders go to different addresses (RAD-254).
  'ship_to_differs', 'not_an_agent'] as const;
const POST_ERRORS = [...DRAFT_ERRORS, 'version_changed', 'year_not_open', 'period_locked', 'month_filed', 'account_inactive', 'no_gst_rate',
  'company_profile_incomplete', 'buyer_details_required', 'needs_override', 'series_full', 'backdate_owner_only'] as const;

/** Invoices, newest first, a page at a time. */
export const listInvoices = sessionContract('GET', '/sales/invoices', 'sales:read', {
  // `orderId`: those billing any of that order's deliveries (RAD-229). `deliveryId`: those billing that delivery (RAD-246).
  input: listInput(z.object({ status: status.optional(), partyId: idString().optional(), orderId: idString().optional(), deliveryId: idString().optional(),
    paymentStatus: paymentStatus().optional(), ...listFilter })),
  output: listOf(listRow),
});
/** One invoice, with its frozen issuer and buyer and its lines. */
export const getInvoice = sessionContract('GET', '/sales/invoices/:id', 'sales:read', {
  input: z.object({ id: idString() }), output: invoice,
});
/** A new draft invoice of a party's posted deliveries' lines. */
export const createInvoice = sessionContract('POST', '/sales/invoices', 'invoices:write', {
  input: invoiceIn, output: z.object({ id: idString() }), errors: [...DRAFT_ERRORS],
});
/** A draft invoice, rewritten whole. */
export const updateInvoice = sessionContract('PUT', '/sales/invoices/:id', 'invoices:write', {
  input: invoiceIn.extend({ id: idString() }), output: z.object({}), errors: [...DRAFT_ERRORS],
});
/** A draft invoice, thrown away: it never had a number. */
export const deleteInvoice = sessionContract('DELETE', '/sales/invoices/:id', 'invoices:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});
/** Posts a draft (F6): the party's credit is checked again, and the price of any line not at its order's (M3-07); the
 * issuer and buyer are frozen, the GST worked out at the rates in force, and its number drawn last. */
export const postInvoice = sessionContract('POST', '/sales/invoices/:id/post', 'invoices:write', {
  input: z.object({ id: idString() }), output: z.object({ number: z.string(), total: money() }), errors: [...POST_ERRORS],
});
/** Asks for an override of a draft invoice's checks: someone holding sales:override approves it (RAD-38). */
export const requestInvoiceOverride = sessionContract('POST', '/sales/invoices/:id/override', 'invoices:write', {
  input: z.object({ id: idString() }), output: z.object({ id: idString(), versionHash: z.string() }), errors: ['wrong_status', 'no_gst_rate', 'backdate_owner_only', 'invoice_too_late', 'date_before_source'],
});
/** The invoice overrides' approval routes (RAD-38). */
export const invoiceOverrideApproval = approvalContracts('sales-invoice-override', 'sales:override',
  // A draft that can no longer be worked out refuses its approval as saving it would.
  [...DRAFT_ERRORS, 'no_gst_rate', 'company_profile_incomplete']);
/** Cancels a posted invoice (ADR-007 §6, F10): its entry mirrored on the cancellation's day, the deliveries it billed
 * open again. Refused while payments or credits are applied to it (RC-126: receipts are never touched), or a credit
 * note stands against it. */
/** A filed invoice's buyer GSTIN corrected (M5-04, RAD-154; ADR-010 §5): GSTR-1 reports it in Table 9A. */
export const amendInvoice = sessionContract('POST', '/sales/invoices/:id/amendments', 'gst:file', {
  input: z.object({ id: idString(), gstin: gstinString(), reason: reason() }), output: z.object({ id: idString() }),
  errors: ['wrong_status', 'not_b2b', 'same_gstin', 'amendment_changes_heads', 'not_filed', 'amendment_window_closed'],
});

export const cancelInvoice = sessionContract('POST', '/sales/invoices/:id/cancel', 'invoices:cancel', {
  input: z.object({ id: idString(), businessDate: dateString(), reason: reason() }), output: z.object({}),
  errors: ['wrong_status', 'date_in_future', 'date_before_source', 'period_locked', 'month_filed', 'year_not_open', 'account_inactive', 'still_applied',
    'credit_note_stands', 'irn_live'],
  dbErrors: { 'RA006:document_still_applied': { code: 'still_applied', message: 'Payments or credits are still applied to this invoice: reverse them first' },
    '23514:ck_invoices_irn_live': { code: 'irn_live', message: 'Its IRN is live: cancel it on the portal and record that first' } },
});

/** PUT /sales/invoices/:id/e-invoice (invoices:write): a posted invoice's e-invoice, entered by hand once (ADR-010 §12,
 * RC-116, D-03): the IRN the portal gave (64 hexadecimal characters), the acknowledgement number and date, and the signed
 * QR text, which the invoice prints as a QR code while the IRN is live. */
export const recordEInvoice = sessionContract('PUT', '/sales/invoices/:id/e-invoice', 'invoices:write', {
  input: z.object({ id: idString(), irn: z.string().trim().regex(/^[0-9a-fA-F]{64}$/, 'An IRN is 64 hexadecimal characters'),
    ackNumber: text(20), ackDate: dateString(), qr: text(4000) }),
  output: z.object({}),
  errors: ['wrong_status', 'irn_recorded', 'date_in_future', 'qr_too_long'],
});
/** POST /sales/invoices/:id/e-invoice/cancel (invoices:write): records that its IRN was cancelled on the portal (within
 * its 24 hours), so the invoice may then be cancelled; the QR no longer prints. */
export const cancelEInvoice = sessionContract('POST', '/sales/invoices/:id/e-invoice/cancel', 'invoices:write', {
  input: z.object({ id: idString() }),
  output: z.object({}),
  errors: ['no_irn', 'irn_cancelled'],
});
