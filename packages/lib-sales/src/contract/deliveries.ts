// Deliveries and delivery returns (M3-08, RAD-112; ADR-007 §1, §3, §4; ADR-006 §4–§6, F5), re-exported by
// ../contract.ts. A delivery takes an order's goods out of a place, the person naming the batches and serials; a
// return takes some back before they're invoiced, into the batches they left with. Both post (stock, units, the
// journal) and draw their numbers (DC, DR) last. Like every contract file it imports only zod, lib-common and other
// libraries' contract entries (D5).
import { cost, dateString, idString, listFilter, listInput, listOf, moneyString, piiRecord, quantityString, reason, sessionContract, UNIT_CONDITIONS } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { shipToOut } from './documents.ts';

const status = z.enum(['draft', 'posted', 'cancelled']);

/** What the person picked for a line: its batches (null for "batch unknown", a negative-stock delivery's part beyond
 * what's on hand) and, for a serialised item, a serial number per unit. */
export const picks = {
  batches: z.array(z.object({ batchId: idString().nullable(), qty: quantityString() })).min(1, 'Pick the batches').max(50),
  serials: z.array(z.string().trim().min(1).max(60)).max(1000),
};
/** The state each returned unit is in (D-059), one entry for each of the line's serials. */
export const conditions = z.array(z.object({ serialNo: z.string().trim().min(1).max(60), condition: z.enum(UNIT_CONDITIONS) })).max(1000);
/** A line's batches as answered, each with its number ("batch unknown" has none), for a screen to name them (#293). */
const numbered = { batches: z.array(z.object({ batchId: idString().nullable(), batchNo: z.string().nullable(), qty: quantityString() })) };
/** What posting wrote: the cost it went out at (cost(), RC-164) and what it sold for, before and with GST. */
const posted = { value: cost(moneyString().nullable()), taxable: moneyString().nullable(), gst: moneyString().nullable() };
const notes = () => z.string().trim().max(500).nullable();
const lines = <T extends z.ZodType>(line: T) => z.array(line).min(1, 'Add at least one line').max(200, 'At most 200 lines');

// The refusals a delivery's or return's draft shares: its date (§4), its lines, and its status.
const DRAFT_ERRORS = ['date_in_future', 'date_before_source', 'wrong_status', 'not_on_source', 'over_quantity',
  'quantity_too_precise', 'unknown_location', 'location_inactive', 'place_not_sellable', 'use_job'] as const;
const POST_ERRORS = [...DRAFT_ERRORS, 'version_changed', 'year_not_open', 'period_locked', 'month_filed', 'account_inactive', 'no_gst_rate', 'not_enough_stock', 'batch_short', 'qty_not_positive', 'batches_mismatch',
  'units_mismatch', 'serial_twice', 'not_serialised', 'unit_damaged', 'mixed_condition', 'unit_held',
  // Posting draws its number, and its stock goes through the engine's valuation and units (RAD-134).
  'series_full', 'no_estimate', 'unit_batch'] as const;

const deliveryLineIn = z.object({ orderLineId: idString(), qty: quantityString(), ...picks });
/** Where the goods are (RAD-244): not part of the posted document, so it's changed until the delivery is cancelled. */
const courier = z.object({ name: z.string().trim().min(1, 'Name the courier').max(80),
  trackingNumber: z.string().trim().min(1).max(60).nullable() }).nullable();
const deliveredOn = dateString().nullable();
const delivery = z.object({
  courier: courier.unwrap().extend({ deliveredOn }).nullable(),
  id: idString(), number: z.string().nullable(), orderId: idString(), partyId: idString(), partyName: z.string(),
  locationId: idString(), businessDate: dateString(), status, notes: z.string().nullable(),
  // Each line's quantity still to invoice, posted lines' only, worked out on read (auditor-3 on #285).
  lines: z.array(deliveryLineIn.extend({ id: idString(), lineNo: z.number().int().positive(), itemId: idString(), sku: z.string(),
    name: z.string(), ...posted, ...numbered, qtyToInvoice: quantityString() })),
});
const deliveryIn = z.object({ orderId: idString(), locationId: idString(), businessDate: dateString(), notes: notes(),
  lines: lines(deliveryLineIn) });

/** Deliveries, newest first, a page at a time. */
export const listDeliveries = sessionContract('GET', '/sales/deliveries', 'sales:read', {
  input: listInput(z.object({ status: status.optional(), partyId: idString().optional(), orderId: idString().optional(),
    ...listFilter })),
  output: listOf(delivery.omit({ lines: true })),
});
/** One delivery with its lines. */
export const getDelivery = sessionContract('GET', '/sales/deliveries/:id', 'sales:read', {
  // approvedBy: the order whose approval let it through, when one did (RAD-234).
  // shipTo: its order's (RAD-254); a delivery keeps no copy of its own.
  input: z.object({ id: idString() }),
  // `stocked`: false for a service charge, which can't come back.
  output: piiRecord('deliveries', delivery.extend({ lines: z.array(delivery.shape.lines.element.extend({ stocked: z.boolean() })), approvedBy: z.object({ id: idString(), number: z.string() }).nullable(), shipTo: shipToOut,
    // True while an invoice must be dated the day the goods left (the lag setting is 0).
    invoiceSameDay: z.boolean(), waitingApproval: z.boolean(),
    // Its order's goods were handed over at the counter: there is no courier to add.
    handedOver: z.boolean(),
    // Serial corrections asked for on its lines (D-068), oldest first: the approved ones and those still waiting.
    swaps: z.array(z.object({ id: idString(), serialOut: z.string(), serialIn: z.string(), askedBy: z.string(), waiting: z.boolean() })),
    // Why a draft's GST can't be worked out, as a draft order's `amounts.note` says it.
    gstNote: z.string().nullable() }),
    { seenWith: 'parties:contact' }),
});
/** A courier's details as a save gives them. */
export const courierIn = courier.unwrap();
/** Sets, corrects or (with null) removes a delivery's courier details, draft or posted (RAD-244). */
export const setDeliveryCourier = sessionContract('PUT', '/sales/deliveries/:id/courier', 'deliveries:write', {
  // `deliveredOn` (D-058) left out keeps what's there.
  input: z.object({ id: idString(), courier: courier.unwrap().extend({ deliveredOn: deliveredOn.optional() }).nullable() }), output: z.object({}),
  errors: ['wrong_status', 'date_in_future', 'date_before_source'],
});
/** A new draft delivery against a confirmed order's lines. */
export const createDelivery = sessionContract('POST', '/sales/deliveries', 'deliveries:write', {
  input: deliveryIn, output: z.object({ id: idString() }), errors: [...DRAFT_ERRORS],
});
/** A draft delivery, rewritten whole. */
export const updateDelivery = sessionContract('PUT', '/sales/deliveries/:id', 'deliveries:write', {
  input: deliveryIn.extend({ id: idString() }), output: z.object({}), errors: [...DRAFT_ERRORS],
});
/** A draft delivery, thrown away: it never had a number. */
export const deleteDelivery = sessionContract('DELETE', '/sales/deliveries/:id', 'deliveries:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});
/** Posts a draft (F5): the party's credit is checked again (M3-07), then the goods go out at the average through Goods
 * Delivered Not Invoiced, and its number is drawn last. Over the credit check it needs an approved override. */
export const postDelivery = sessionContract('POST', '/sales/deliveries/:id/post', 'deliveries:write', {
  input: z.object({ id: idString() }), output: z.object({ number: z.string() }), errors: [...POST_ERRORS, 'needs_override'],
});
/** Asks for an override of a draft delivery's credit check: someone holding sales:override approves it (RAD-38). */
export const requestDeliveryOverride = sessionContract('POST', '/sales/deliveries/:id/override', 'deliveries:write', {
  input: z.object({ id: idString() }), output: z.object({ id: idString(), versionHash: z.string() }), errors: ['wrong_status', 'no_gst_rate'],
});
/** The delivery overrides' approval routes (RAD-38). */
export const deliveryOverrideApproval = approvalContracts('sales-delivery-override', 'sales:override', ['no_gst_rate', 'company_profile_incomplete']);

/** The posted deliveries not yet fully invoiced, oldest first (ADR-007 §4): what's waiting for its invoice. */
export const listToInvoice = sessionContract('GET', '/sales/deliveries/to-invoice', 'sales:read', {
  input: listInput(z.object({ partyId: idString().optional(), ...listFilter })),
  output: listOf(z.object({ id: idString(), number: z.string(), partyId: idString(), partyName: z.string(), businessDate: dateString(),
    toInvoice: moneyString(),
    // Its lines still to invoice, each with how many and its item (auditor-3 on #285), and the order line it came from (RAD-228).
    lines: z.array(z.object({ id: idString(), lineNo: z.number().int().positive(), orderLineNo: z.number().int().positive(), itemId: idString(), sku: z.string(), name: z.string(),
      qtyToInvoice: quantityString() })) })),
});

const returnLineIn = z.object({ deliveryLineId: idString(), qty: quantityString(), ...picks, conditions: conditions.optional() });
const deliveryReturn = z.object({
  id: idString(), number: z.string().nullable(), deliveryId: idString(), partyId: idString(), partyName: z.string(),
  locationId: idString(), businessDate: dateString(), status, notes: z.string().nullable(), reason: z.string().nullable(),
  // Each line with its item's SKU and name (auditor-3 on #288).
  lines: z.array(returnLineIn.extend({ conditions, id: idString(), lineNo: z.number().int().positive(), itemId: idString(), sku: z.string(),
    name: z.string(), ...posted, ...numbered })),
});
const returnIn = z.object({ deliveryId: idString(), locationId: idString(), businessDate: dateString(), reason: reason(), notes: notes(),
  lines: lines(returnLineIn) });

/** Delivery returns, newest first, a page at a time. */
export const listDeliveryReturns = sessionContract('GET', '/sales/delivery-returns', 'sales:read', {
  input: listInput(z.object({ status: status.optional(), deliveryId: idString().optional(), partyId: idString().optional(),
    ...listFilter })),
  output: listOf(deliveryReturn.omit({ lines: true })),
});
/** How many delivery returns are in each status, within the principal's scope as the list is: a screen's counts
 * (RC-176: a list has no total; auditor-3 on #288). A delivery's own when `deliveryId` is given. */
export const countDeliveryReturns = sessionContract('GET', '/sales/delivery-return-counts', 'sales:read', {
  input: z.object({ deliveryId: idString().optional() }),
  output: z.object({ byStatus: z.record(status, z.number().int().nonnegative()) }),
});
/** One delivery return with its lines. */
export const getDeliveryReturn = sessionContract('GET', '/sales/delivery-returns/:id', 'sales:read', {
  input: z.object({ id: idString() }), output: deliveryReturn,
});
/** A new draft return of a posted delivery's lines, into the batches they left with. */
export const createDeliveryReturn = sessionContract('POST', '/sales/delivery-returns', 'deliveries:write', {
  input: returnIn, output: z.object({ id: idString() }), errors: [...DRAFT_ERRORS, 'not_a_rejects_place', 'condition_required'],
});
/** A draft return, rewritten whole. */
export const updateDeliveryReturn = sessionContract('PUT', '/sales/delivery-returns/:id', 'deliveries:write', {
  input: returnIn.extend({ id: idString() }), output: z.object({}), errors: [...DRAFT_ERRORS, 'not_a_rejects_place', 'condition_required'],
});
/** A draft return, thrown away. */
export const deleteDeliveryReturn = sessionContract('DELETE', '/sales/delivery-returns/:id', 'deliveries:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});
/** Posts a draft return (F5's variant): the goods come back at their share of what they went out at, and Goods
 * Delivered Not Invoiced releases the same; its number is drawn last. */
export const postDeliveryReturn = sessionContract('POST', '/sales/delivery-returns/:id/post', 'deliveries:write', {
  input: z.object({ id: idString() }), output: z.object({ number: z.string() }), errors: [...POST_ERRORS, 'not_a_rejects_place', 'reason_required', 'condition_required'],
});

// Cancelling a posted delivery or return (RAD-114, ADR-007 §6), under its own key: the stock and entries mirrored on
// the cancellation's day, nothing deleted.
// A cancel's units must still be where the document left them: the stock engine refuses one that has moved on since
// (units_mismatch, auditor-2 on #365).
const CANCEL_ERRORS = ['wrong_status', 'date_in_future', 'date_before_source', 'period_locked', 'month_filed', 'year_not_open', 'account_inactive',
  'not_enough_stock', 'batch_short', 'already_reversed', 'not_reversible', 'units_mismatch'] as const;
const cancelIn = z.object({ id: idString(), businessDate: dateString(), reason: reason() });
/** Cancels a posted delivery while nothing on it is invoiced or taken back: its goods come back at the values they went out
 * at, its units with them, and an order it closed opens again. */
export const cancelDelivery = sessionContract('POST', '/sales/deliveries/:id/cancel', 'deliveries:cancel', {
  input: cancelIn, output: z.object({}), errors: [...CANCEL_ERRORS, 'delivery_in_use', 'fitted_parts', 'serial_swapped'],
});
/** Cancels a posted delivery return: its goods go back out to the customer at the values they came back at (RC-207). */
export const cancelDeliveryReturn = sessionContract('POST', '/sales/delivery-returns/:id/cancel', 'deliveries:cancel', {
  input: cancelIn, output: z.object({}), errors: [...CANCEL_ERRORS, 'over_quantity', 'booking_live'],
});
