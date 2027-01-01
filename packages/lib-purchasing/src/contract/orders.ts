// Purchase orders (M4-01, RAD-136; ADR-008 §1, §3, §4, §5, §13), re-exported by ../contract.ts. A PO posts nothing: it's
// a draft, then placed (numbered PO/YY-YY/NNNNN), then closed when every line is received or closed short with a reason,
// or cancelled while nothing has been received against it. Placing compares its total (with tax) with the placer's role
// limit: within it, it's placed at once; above it, it waits for someone else's approval under purchasing:approve, and
// the approval places it. Like every contract file it imports only zod, lib-common and other libraries' contract
// entries (D5).
import {
  cost, dateString, idString, listFilter, listInput, listOf, moneyString, PURCHASE_ORDER_STATUSES, quantityString, reason, sessionContract, textIn, unitPriceString,
} from '@radcore/lib-common';
import { approvalContracts, printContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const status = z.enum(PURCHASE_ORDER_STATUSES);
// Every rate, value, tax and total on a PO is a cost, masked without cost:read (RAD-232, ADR-001 §7a).
const money = () => cost(moneyString().nullable());
const roleKey = () => z.string().regex(/^[a-z][a-z_]{1,31}$/, 'Not a role');

export { textIn };
const texts = () => z.array(textIn).max(50, 'At most 50 sections and notes').optional();

/** A line as sent: an item, how many, and its rate per unit before tax (ADR-008 §5), in the order's currency. */
const lineIn = z.object({ itemId: idString(), qty: quantityString(), rate: unitPriceString() });
/** A line's tax, worked out by lib-gst as a sale's is, from the supplier's state against ours: on read while a draft,
 * stored when placed. While it can't be worked out (our state isn't set, or the item has no rate), only its taxable
 * value is there. */
const lineAmounts = z.object({ gstRate: z.string().nullable(), gstRateSource: z.string().nullable(), taxable: cost(moneyString()), cgst: money(),
  sgst: money(), igst: money(), lineTotal: money() });
/** The PO's place of supply and totals, rounded to the rupee, with `note` saying what's missing while a draft's tax
 * can't be worked out. */
const amounts = z.object({ placeOfSupply: z.string().nullable(), taxable: cost(moneyString()), cgst: money(), sgst: money(), igst: money(),
  roundOff: cost(z.string().nullable()), total: money(), note: z.string().nullable() });
/** A line as answered, with its item's SKU, name and unit, and how much of it has come in (M4-02; 0 until then). */
const lineOut = lineIn.extend({ rate: cost(unitPriceString()), foreignRate: cost(unitPriceString().nullable()), id: idString(), lineNo: z.number().int().positive(), sku: z.string(), name: z.string(), unit: z.string(),
  received: quantityString(), amounts: lineAmounts,
  /** How many can still be received: ordered, less every receipt posted or in draft (the sum `over_ordered` checks), 0 if none. */
  toReceive: quantityString(),
  /** The goods a bill can still bill, one entry per posted receipt line the reader may see with accepted goods left: accepted, less
   * what returns took, less what posted bills billed (the sum posting checks, `over_received`). Rejected goods aren't here. */
  toBill: z.array(z.object({ receiptId: idString(), receiptLineId: idString(), receiptNumber: z.string().nullable(), qty: quantityString() })) });
const lines = () => z.array(lineIn).min(1, 'Add at least one line').max(200, 'At most 200 lines');
const header = z.object({
  id: idString(), number: z.string().nullable(), supplierId: idString(), supplierName: z.string(), businessDate: dateString(),
  expectedBy: dateString().nullable(), status, total: money(),
  /** Whether a request for its approval is waiting (ADR-008 §5): a draft placed above its placer's limit. */
  awaitingApproval: z.boolean(),
});
const order = header.extend({
  /** An overseas supplier's order: its currency, and the rupees one unit of it is. Null for a rupee order. */
  currency: z.string().nullable(), fxRate: z.string().nullable(),
  notes: z.string().nullable(), amounts, lines: z.array(lineOut), texts: z.array(textIn),
  /** The total its approval was for, where one was needed: a change above it is refused (over_approved). */
  approvedTotal: money(),
  /** Why a person closed it with lines still to come. */
  closedReason: z.string().nullable(),
  /** Why the approver turned its latest request down, and when: only while it is a draft whose latest request was rejected. */
  rejection: z.object({ reason: z.string().nullable(), at: z.string() }).nullable(),
});
const orderShape = z.object({ supplierId: idString(), businessDate: dateString(), expectedBy: dateString().nullable(),
  // Both or neither (D-001): an overseas supplier's order takes them, anyone else's doesn't.
  currency: z.string().trim().toUpperCase().regex(/^(?!INR$)[A-Z]{3}$/, 'Write a foreign currency’s 3 letters, such as USD: rupees need none').nullable().optional(),
  fxRate: z.string().regex(/^(?!0+(\.0+)?$)\d{1,6}(\.\d{1,6})?$/, 'Write what one unit of the currency is in rupees').nullable().optional(),
  notes: z.string().trim().max(500).nullable(), lines: lines(), texts: texts() });
/** Its expected-by date, when given, isn't before its own (the auditor on #333). Applied to each input: a refined
 * object can't be extended. */
const expectedAfter = <T extends z.ZodType<{ businessDate: string; expectedBy: string | null }>>(s: T) =>
  s.refine((o) => o.expectedBy === null || o.expectedBy >= o.businessDate, { path: ['expectedBy'], message: 'Expected on or after the order’s date' });
const orderIn = expectedAfter(orderShape);

// What a draft's save can refuse: its dates (ADR-008 §4), its supplier and items, and its status.
const DRAFT_ERRORS = ['cost_read_needed', 'date_in_future', 'year_not_open', 'period_locked', 'month_filed', 'unknown_party', 'not_a_supplier', 'currency_needed', 'currency_not_taken', 'rate_too_large', 'unknown_item',
  'item_inactive', 'quantity_too_precise', 'wrong_status'] as const;
// What placing adds: the tax worked out and stored, the number drawn, and a check that the approved version still holds.
const PLACE_ERRORS = [...DRAFT_ERRORS, 'no_gst_rate', 'company_profile_incomplete', 'version_changed', 'series_full'] as const;
/** What placing answers: placed at once (with its number), or waiting for approval (with the request's id and the version
 * hash it was asked for), when its total is above the placer's limit. */
const placed = z.object({ status: z.enum(['placed', 'pending_approval']), number: z.string().nullable(), approvalId: idString().nullable(),
  versionHash: z.string().nullable() });

/** Purchase orders, newest first, a page at a time; the principal's own where that's their scope. */
export const listPurchaseOrders = sessionContract('GET', '/purchasing/orders', 'purchasing:read', {
  input: listInput(z.object({ ...listFilter, status: status.optional(), supplierId: idString().optional() })),
  output: listOf(header),
});
/** What waits in purchasing, within the reader's scope as the lists are (Home's waiting counts, RAD-194): orders placed
 * and not yet closed (still to receive), and draft bills (still to match and post). */
export const countPurchasing = sessionContract('GET', '/purchasing/counts', 'purchasing:read', {
  input: z.object({}), output: z.object({ ordersPlaced: z.number().int().nonnegative(), billsDraft: z.number().int().nonnegative() }),
});
/** One purchase order, with its lines and amounts. */
export const getPurchaseOrder = sessionContract('GET', '/purchasing/orders/:id', 'purchasing:read', {
  input: z.object({ id: idString() }), output: order,
});
/** A new draft purchase order. */
export const createPurchaseOrder = sessionContract('POST', '/purchasing/orders', 'purchasing:write', {
  input: orderIn, output: z.object({ id: idString() }), errors: [...DRAFT_ERRORS],
});
/**
 * A draft rewritten whole; or a placed PO's lines, which stays placed. A placed PO raised above both what was approved
 * and its placer's limit is refused (`over_approved`, the architect on RAD-136) and keeps its lines: more goods go on
 * a new PO, a price rise is caught at the bill, and a rework is closing it short and raising another. Lowering it, or a
 * change within the higher of the two, saves. A placed PO keeps its supplier and date, which its number and approval were given for
 * (`fixed_once_placed`), and no line goes below what has come in against it, nor is a received line removed
 * (`po_received`, as a sales order's `order_delivered`; the auditor on #333). Nor is a line a supplier's bill names
 * removed or given another item (`po_billed`, RAD-138).
 */
export const updatePurchaseOrder = sessionContract('PUT', '/purchasing/orders/:id', 'purchasing:write', {
  input: expectedAfter(orderShape.extend({ id: idString() })), output: z.object({}),
  errors: [...DRAFT_ERRORS, 'no_gst_rate', 'company_profile_incomplete', 'over_approved', 'fixed_once_placed', 'po_received', 'po_billed'],
});
/** A draft thrown away: it never had a number, and any request for its approval is closed first. */
export const deletePurchaseOrder = sessionContract('DELETE', '/purchasing/orders/:id', 'purchasing:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});
/** Places a draft: at once within its placer's limit, else by asking for approval. */
export const placePurchaseOrder = sessionContract('POST', '/purchasing/orders/:id/place', 'purchasing:write', {
  input: z.object({ id: idString() }), output: placed, errors: [...PLACE_ERRORS],
});
/** The purchase orders' approval routes (RAD-38): someone other than the placer, holding purchasing:approve, decides,
 * and approving places it. Approving re-checks what can change while the request waits: the draft's status, its date
 * against the year and the period lock, its tax, that its supplier and items are still switched on, and the series
 * (the auditor on #333). */
export const purchaseOrderApproval = approvalContracts('purchase-order', 'purchasing:approve',
  ['cost_read_needed', 'wrong_status', 'no_gst_rate', 'company_profile_incomplete', 'year_not_open', 'period_locked', 'month_filed', 'series_full', 'not_a_supplier',
    'currency_needed', 'currency_not_taken', 'item_inactive'], {}, ['cost_read_needed']);
/** Closes a placed PO with lines still to come, with the reason (closed short). */
export const closePurchaseOrder = sessionContract('POST', '/purchasing/orders/:id/close', 'purchasing:write', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});
/** Cancels a draft or placed PO while nothing has been received against it. */
export const cancelPurchaseOrder = sessionContract('POST', '/purchasing/orders/:id/cancel', 'purchasing:write', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status', 'po_received'],
});
/** A placed PO's A4 printout, or on the roll (RAD-120's engine). It isn't a tax document, so the supplier's personal
 * fields print as the screen shows them; a draft has no number yet. */
export const printPurchaseOrder = printContract('/purchasing/orders/:id/pdf', 'purchasing:read', 'purchase_orders', ['wrong_status', 'cost_read_needed']);

/** The PO limits (ADR-008 §5; purchasing:approve, since with an order's waiting-for-approval it gives away its size, RAD-232): each role's own, and the default a role without one takes (purchasing.order_limit_default,
 * 0 until set, so every PO is approved: Sarthak, 22 Nov). */
export const listPurchaseOrderLimits = sessionContract('GET', '/purchasing/order-limits', 'purchasing:approve', {
  input: z.object({}),
  output: z.object({ defaultMaxTotal: moneyString(), roles: z.array(z.object({ role: z.string(), maxTotal: moneyString() })) }),
});
/** Sets a role's PO limit, or the default when `role` is null; a null limit removes a role's own, so it takes the
 * default again, and a null default resets it to 0. As the discount limits are set (the architect on RAD-136). */
export const setPurchaseOrderLimit = sessionContract('PUT', '/purchasing/order-limits', 'purchasing:approve', {
  input: z.object({ role: roleKey().nullable(), maxTotal: moneyString().nullable(), reason: reason() }), output: z.object({}),
  errors: ['unknown_role'],
});
