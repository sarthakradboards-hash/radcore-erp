// Credit notes (M3-10, RAD-114; ADR-007 §6; ADR-006 §6, F9, F25, F26), re-exported by ../contract.ts. A note credits a
// posted invoice, line by line, never past what's left of it: value only, or goods back into a place at the value they
// went out at. Someone else approves every note (credit_notes:approve, with the second factor), and approving posts it:
// Dr Sales and Output GST (GST Borne on Late Credit Notes past section 34's limit), Cr Debtors, the round-off, and for
// goods Dr Stock, Cr COGS; it applies to its invoice, and pays any counter refund drafted with it. Like every contract
// file it imports only zod, lib-common and other libraries' contract entries (D5).
import { listFilter, cost, dateString, idString, listInput, listOf, moneyString, quantityString, reason, sessionContract } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { conditions } from './deliveries.ts';

const status = z.enum(['draft', 'posted', 'cancelled']);
const kind = z.enum(['value', 'goods']);
const money = () => moneyString();

/** Goods back name a quantity and the batches and serials they come back in; value only, the taxable value credited. */
const lineIn = z.object({
  invoiceLineId: idString().optional(), openingInvoiceLineId: idString().optional(), itemId: idString().optional(), qty: quantityString().optional(), taxable: money().optional(),
  batches: z.array(z.object({ batchId: idString().nullable(), qty: quantityString() })).max(50).optional(),
  serials: z.array(z.string().trim().min(1).max(60)).max(1000).optional(),
  conditions: conditions.optional(),
});
/** A counter refund (F26), paid from cash or a bank account as the note posts. */
const refundIn = z.object({ amount: money(), accountId: idString() }).nullable();
const noteIn = z.object({
  invoiceId: idString().optional(), openingInvoiceId: idString().optional(), kind, businessDate: dateString(), locationId: idString().nullable(), reason: reason(), refund: refundIn,
  lines: z.array(lineIn).min(1, 'Add at least one line').max(200, 'At most 200 lines'),
}).superRefine((n, c) => {
  if ((n.kind === 'goods') !== (n.locationId !== null)) {
    c.addIssue({ code: 'custom', path: ['locationId'], message: n.kind === 'goods' ? 'Choose where the goods come back to' : 'Only goods back go to a place' });
  }
  const opening = n.openingInvoiceId !== undefined;
  if (opening === (n.invoiceId !== undefined)) c.addIssue({ code: 'custom', path: ['invoiceId'], message: 'Name the invoice or the opening invoice' });
  // Goods from before the move come back by a stock adjustment (the architect on RAD-166).
  if (opening && n.kind !== 'value') c.addIssue({ code: 'custom', path: ['kind'], message: 'An opening invoice is credited by value: bring goods back with a stock adjustment' });
  for (const [i, l] of n.lines.entries()) {
    // A note for nothing would still take a CN number that goes into the GST return.
    for (const at of ['taxable', 'qty'] as const) {
      if (/^0*\.?0*$/.test(l[at] ?? '-')) c.addIssue({ code: 'custom', path: ['lines', i, at], message: 'Enter more than 0, or leave it empty' });
    }
    const named = opening ? l.openingInvoiceLineId !== undefined && l.itemId !== undefined && l.invoiceLineId === undefined
      : l.invoiceLineId !== undefined && l.openingInvoiceLineId === undefined && l.itemId === undefined;
    if (!named) c.addIssue({ code: 'custom', path: ['lines', i], message: opening ? 'Name the opening invoice’s line and an item' : 'Name the invoice’s line' });
    const goods = l.qty !== undefined && l.batches !== undefined && l.taxable === undefined;
    const value = l.taxable !== undefined && l.qty === undefined && l.batches === undefined && l.serials === undefined;
    if (n.kind === 'goods' ? !goods : !value) {
      c.addIssue({ code: 'custom', path: ['lines', i], message: n.kind === 'goods' ? 'Goods back name a quantity and batches' : 'A value credit names a taxable value' });
    }
  }
});

const line = z.object({
  id: idString(), lineNo: z.number().int().positive(), invoiceLineId: idString().nullable(), openingInvoiceLineId: idString().nullable(), itemId: idString(), sku: z.string(), name: z.string(),
  qty: quantityString().nullable(),
  batches: z.array(z.object({ batchId: idString().nullable(), qty: quantityString() })), serials: z.array(z.string()), conditions,
  taxable: money().nullable(), gstRate: z.string().nullable(), gstRateSource: z.string().nullable(), cgst: money().nullable(),
  sgst: money().nullable(), igst: money().nullable(), lineTotal: money().nullable(), cost: cost(money().nullable()),
});
const header = z.object({
  id: idString(), number: z.string().nullable(), kind, invoiceId: idString().nullable(), openingInvoiceId: idString().nullable(), partyId: idString(), partyName: z.string(),
  businessDate: dateString(), status, total: money(),
});
const note = header.extend({
  locationId: idString().nullable(), reason: z.string(), refund: z.object({ amount: money(), accountId: idString() }).nullable(),
  late: z.boolean(), taxable: money(), cgst: money(), sgst: money(), igst: money(), roundOff: z.string(), lines: z.array(line),
  // The posted payments that refunded it; none for a reader without payments:read.
  refunds: z.array(z.object({ id: idString(), number: z.string() })),
  // Where its approval stands (ui-2 on #298, like the order's override): a request waiting, approved (approving posts
  // it, so a posted or cancelled note was), or neither (a draft not sent, or one whose request was declined or expired).
  approval: z.enum(['none', 'pending', 'approved']),
  // A draft's amounts are worked out on read, as posting would (e2e-playwright on #299); while its invoice or lines
  // refuse it, they're blank and this says why. Null once posted, when they're the stored ones.
  amountsNote: z.string().nullable(),
  // Where it's applied (RAD-114, for ui-2's "reverse the application"): each application to its invoice, oldest first,
  // and whether it's been reversed (POST /credit-applications/:id/reverse).
  applications: z.array(z.object({ id: idString(), documentTable: z.string(), documentId: idString(), documentNumber: z.string().nullable(),
    amount: money(), businessDate: dateString(), reversed: z.boolean() })),
});

// The refusals a draft shares: its invoice, its date, its lines and its place.
const DRAFT_ERRORS = ['not_a_rejects_place', 'wrong_status', 'date_in_future', 'date_before_source', 'not_on_source', 'over_quantity', 'quantity_too_precise',
  'exceeds_invoice', 'exceeds_credit', 'unknown_location', 'location_inactive', 'use_job', 'invoice_cancelled',
  'company_profile_incomplete', 'no_gst_rate', 'condition_required'] as const;
/** A refund of the note's credit, refused by the database by name when approval posts it (#269). */
const CREDIT_REFUND_DB_ERRORS = {
  'RA006:refund_credit_not_posted': { code: 'credit_not_posted', message: 'Refund a credit note only once it’s posted' },
  'RA006:refund_credit_party_mismatch': { code: 'refund_other_party', message: 'A refund goes back to the credit note’s party' },
  'RA006:refund_credit_before_source': { code: 'date_before_source', message: 'A refund is dated on or after its credit note' },
  'RA006:refund_credit_side_mismatch': { code: 'wrong_credit', message: 'A refund pays a customer back against a credit note' },
  'RA006:refund_exceeds_credit': { code: 'exceeds_credit', message: 'That’s more than is left of the credit note' },
  'RA006:allocatable_document_missing': { code: 'wrong_credit', message: 'There’s no such credit note' },
  '23503:fk_payments_credit_table': { code: 'wrong_credit', message: 'Refunds aren’t made against that kind of document' },
} as const;

/** Credit notes, newest first, a page at a time. */
export const listCreditNotes = sessionContract('GET', '/sales/credit-notes', 'sales:read', {
  input: listInput(z.object({ status: status.optional(), invoiceId: idString().optional(), openingInvoiceId: idString().optional(),
    partyId: idString().optional(), ...listFilter })),
  output: listOf(header),
});
/** One credit note with its lines. */
export const getCreditNote = sessionContract('GET', '/sales/credit-notes/:id', 'sales:read', {
  input: z.object({ id: idString() }), output: note,
});
/** A new draft credit note against a posted invoice. */
export const createCreditNote = sessionContract('POST', '/sales/credit-notes', 'credit_notes:write', {
  input: noteIn, output: z.object({ id: idString() }), errors: [...DRAFT_ERRORS, 'not_money_account'],
});
/** A draft credit note, thrown away: it never had a number. */
export const deleteCreditNote = sessionContract('DELETE', '/sales/credit-notes/:id', 'credit_notes:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});
/** Sends a draft for approval: someone holding credit_notes:approve approves it, which posts it (RAD-38). */
export const requestCreditNoteApproval = sessionContract('POST', '/sales/credit-notes/:id/approval', 'credit_notes:write', {
  input: z.object({ id: idString() }), output: z.object({ id: idString(), versionHash: z.string() }),
  errors: ['wrong_status', 'exceeds_invoice', 'invoice_cancelled', 'not_on_source', 'over_quantity', 'quantity_too_precise', 'company_profile_incomplete',
    'no_gst_rate', 'condition_required'],
});
/** The credit notes' approval routes (RAD-38): approving posts the note, applies it to its invoice and pays its refund. */
export const creditNoteApproval = approvalContracts('credit-note', 'credit_notes:approve',
  [...DRAFT_ERRORS, 'year_not_open', 'period_locked', 'month_filed', 'account_inactive', 'batches_mismatch', 'units_mismatch',
    'serial_twice', 'not_serialised', 'credit_not_posted', 'refund_other_party', 'wrong_credit', 'unknown_account', 'not_money_account',
    // Posting draws the note's number, and goods back go through the stock engine (RAD-134).
    'series_full', 'no_estimate', 'unit_batch'],
  CREDIT_REFUND_DB_ERRORS);
/** Cancels a posted credit note (ADR-007 §6): its entry mirrored on the cancellation's day, goods back out again at the
 * value they came back at (RC-207). Refused while it's applied or refunded: reverse those first. */
export const cancelCreditNote = sessionContract('POST', '/sales/credit-notes/:id/cancel', 'credit_notes:cancel', {
  input: z.object({ id: idString(), businessDate: dateString(), reason: reason() }), output: z.object({}),
  errors: ['wrong_status', 'date_in_future', 'date_before_source', 'period_locked', 'month_filed', 'year_not_open', 'account_inactive', 'still_applied',
    'not_enough_stock', 'batch_short', 'units_mismatch', 'already_reversed', 'not_reversible'],
  dbErrors: { 'RA006:document_still_applied': { code: 'still_applied', message: 'This credit note is still applied or refunded: reverse that first' } },
});
