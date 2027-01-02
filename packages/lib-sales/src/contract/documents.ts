// Quotes and orders (M3-08, RAD-112; ADR-007 §1, §3, §4), re-exported by ../contract.ts. They post nothing: each moves
// through its statuses by its own routes, and draws its number when it's sent or confirmed. Dates are bounded (RC-111):
// not after today, and an order not before its quote. Like every contract file it imports only zod, lib-common and
// other libraries' contract entries (D5).
import {
  addressLineString, cityString, dateString, gstinString, idString, listFilter, listInput, listOf, moneyString, momentString, percentString, pii, piiRecord, pincodeString, principalOut, quantityString, reason, SALES_ORDER_STATUSES, SALES_QUOTE_STATUSES,
  sessionContract, stateCodeString, textIn, unitPriceString,
} from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';

/** A line as sent: an item, how many, at what rate per unit before GST, less a discount. */
export const lineIn = z.object({
  // Never negative (quantityString), and more than 0: a line of nothing is refused here, not left for the database to fail on.
  itemId: idString(), qty: quantityString().refine((q) => /[1-9]/.test(q), 'Enter a quantity of more than 0'), rate: unitPriceString(), discountPercent: percentString({ max: '100' }),
});
/** A line's amounts (the architect on RAD-112): its GST rate in force on the document's date and that rate's source, its
 * taxable value and tax, worked out as an invoice's. A draft's are worked out on read; a sent quote's or confirmed
 * order's are the ones stored then. While a draft's tax can't be worked out (the company's state isn't set, or an item
 * has no rate), only its taxable value is there. */
const money = () => moneyString().nullable();
const lineAmounts = z.object({ gstRate: z.string().nullable(), gstRateSource: z.string().nullable(), taxable: moneyString(), cgst: money(),
  sgst: money(), igst: money(), lineTotal: money() });
/** The document's place of supply and totals, rounded to the rupee as an invoice's, with `note` saying what's missing
 * while a draft's tax can't be worked out. */
const amounts = z.object({ placeOfSupply: z.string().nullable(), taxable: moneyString(), cgst: money(), sgst: money(), igst: money(),
  roundOff: z.string().nullable(), total: money(), note: z.string().nullable() });
// A line as answered, with its item's SKU and name, so a screen needn't look each item up (RAD-125), and its amounts.
const lineOut = lineIn.extend({ id: idString(), lineNo: z.number().int().positive(), sku: z.string(), name: z.string(),
  amounts: lineAmounts });
const lines = () => z.array(lineIn).min(1, 'Add at least one line').max(200, 'At most 200 lines');
const notes = () => z.string().trim().max(500).nullable();
export { textIn };
// Texts follow the same rule as the lines beside them: a confirmed order with no delivery still takes a change, and a sent quote, a cancelled order or a delivered one does not (the architect on RAD-228).
// Left out, they are kept as they are; an empty list removes them.
const texts = () => z.array(textIn).max(50, 'At most 50 sections and notes').optional();

// The refusals a quote's or order's writes share: the date's bounds (§4), its party and items, and its status.
const DOCUMENT_ERRORS = ['date_in_future', 'date_before_source', 'unknown_party', 'not_a_customer', 'unknown_item',
  'quantity_too_precise', 'wrong_status'] as const;

const quote = z.object({
  id: idString(), number: z.string().nullable(), partyId: idString(), partyName: z.string(), businessDate: dateString(),
  validUntil: dateString().nullable(), status: z.enum(SALES_QUOTE_STATUSES), notes: z.string().nullable(), amounts,
  lines: z.array(lineOut), texts: z.array(textIn),
  /** When it was last emailed to the party and by whom (RAD-229); null if it never was. */
  emailedAt: momentString().nullable(), emailedBy: principalOut.nullable(),
});
const quoteIn = z.object({ partyId: idString(), businessDate: dateString(), validUntil: dateString().nullable(), notes: notes(), lines: lines(), texts: texts() });
/** A quote cannot run out before it is made (the database holds the same rule). */
const inDate: [(q: { businessDate: string; validUntil: string | null }) => boolean, { path: string[]; message: string }] = [
  (q) => q.validUntil === null || q.validUntil >= q.businessDate,
  { path: ['validUntil'], message: 'Valid until cannot be before the quote’s date' }];
// A list shows the total stored when a quote was sent or an order confirmed; a draft's isn't worked out for a list.
/** `orderWaiting`: accepted, but the order it made is still a draft. */
const quoteRow = quote.omit({ lines: true, texts: true, amounts: true, emailedAt: true, emailedBy: true }).extend({ total: moneyString().nullable(), orderWaiting: z.boolean() });

/** Quotes, newest first, a page at a time. */
export const listQuotes = sessionContract('GET', '/sales/quotes', 'sales:read', {
  input: listInput(z.object({ status: z.enum(SALES_QUOTE_STATUSES).optional(), partyId: idString().optional(), leadId: idString().optional(), ...listFilter })),
  output: listOf(quoteRow),
});
/** How many quotes are in each status, within the principal's scope as the list is: a screen's count cards (ADR-001,
 * RC-176: a list has no total). A party's own when `partyId` is given. */
export const countQuotes = sessionContract('GET', '/sales/quote-counts', 'sales:read', {
  input: z.object({ partyId: idString().optional() }),
  output: z.object({ byStatus: z.record(z.enum(SALES_QUOTE_STATUSES), z.number().int().nonnegative()) }),
});
/** One quote with its lines, and the order it became (`orderId`, read through the order's quote_id; null when there's
 * none, or it's an order the principal may not open). `leadId` is the lead it was made from, if any. */
export const getQuote = sessionContract('GET', '/sales/quotes/:id', 'sales:read', {
  input: z.object({ id: idString() }), output: quote.extend({ orderId: idString().nullable(), leadId: idString().nullable() }),
});
/** A new draft quote. */
export const createQuote = sessionContract('POST', '/sales/quotes', 'sales:write', {
  input: quoteIn.refine(...inDate), output: z.object({ id: idString() }), errors: [...DOCUMENT_ERRORS, 'counter_customer_only'],
});
/**
 * A quotation from a lead (BRD AC-04, RAD-229; leads:write too, and parties:write when a party is made). The party is
 * `partyId`, else the one the lead already has, else the holder of `gstin`, else the one with the lead's phone, else a
 * new customer in Masters (`stateCode`, or the GSTIN's, or the company's; `name`, or the lead's). Several parties on
 * the phone are `choose_party`, and so is a typed GSTIN the party found doesn't hold. The lead becomes converted. A lead has one live quote: asked again, it answers that one
 * with `existing` true and changes nothing, until that one is declined or expired.
 */
export const quoteLead = sessionContract('POST', '/sales/leads/:id/quote', 'sales:write', {
  input: quoteIn.omit({ partyId: true }).extend({ id: idString(), partyId: idString().optional(), gstin: gstinString().optional(),
    stateCode: stateCodeString().optional(), name: z.string().trim().min(1).max(200).optional(),
    // A new customer's address (Rule 46), by the party's own rules (lib-common); an existing party's is never touched.
    addressLine1: addressLineString().min(1).optional(), city: cityString().min(1).optional(), pincode: pincodeString().optional() }).refine(...inDate),
  output: z.object({ quoteId: idString(), partyId: idString(), partyCreated: z.boolean(), existing: z.boolean() }),
  errors: [...DOCUMENT_ERRORS, 'counter_customer_only', 'choose_party', 'gstin_taken', 'lead_taken', 'company_profile_incomplete',
    'buyer_details_required'],
});
/** GET /sales/b2c-limit (sales:read): the figure at which an unregistered buyer must be named (Rule 46), and what it is judged on,
 * so a quote's form can ask for the address in time. Only these two settings, never the rest (those are settings:read's). */
export const getB2cLimit = sessionContract('GET', '/sales/b2c-limit', 'sales:read', {
  input: z.object({}), output: z.object({ limit: moneyString(), basis: z.enum(['invoice_value', 'taxable_value']) }),
});
/** A draft quote, rewritten whole. */
export const updateQuote = sessionContract('PUT', '/sales/quotes/:id', 'sales:write', {
  input: quoteIn.extend({ id: idString() }).refine(...inDate), output: z.object({}), errors: [...DOCUMENT_ERRORS, 'counter_customer_only'],
});
/** A draft quote, thrown away: it never had a number, so it leaves no gap. */
export const deleteQuote = sessionContract('DELETE', '/sales/quotes/:id', 'sales:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});
/** Sends a draft: its number is drawn, last (§3), and it's no longer edited. */
export const sendQuote = sessionContract('POST', '/sales/quotes/:id/send', 'sales:write', {
  input: z.object({ id: idString() }), output: z.object({ number: z.string() }),
  errors: ['wrong_status', 'date_in_future', 'year_not_open', 'period_locked', 'month_filed', 'company_profile_incomplete', 'no_gst_rate', 'series_full'],
});
/** Emails a sent (or accepted) quote's PDF to its party (RAD-229): queued, and sent once the request has committed.
 * `no_email`: the party has no email address. `emailed_recently`: it was asked for a few minutes ago. The quote must be
 * within `sales:write`'s scope. WhatsApp waits for RAD-108. */
export const emailQuote = sessionContract('POST', '/sales/quotes/:id/email', 'sales:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status', 'no_email', 'no_mail_account', 'emailed_recently'],
});
/** The party accepted a sent quote: it makes a draft order with its lines, dated `businessDate` (not before the quote). */
export const acceptQuote = sessionContract('POST', '/sales/quotes/:id/accept', 'sales:write', {
  input: z.object({ id: idString(), businessDate: dateString() }), output: z.object({ orderId: idString() }),
  errors: ['wrong_status', 'date_in_future', 'date_before_source'],
});
/** The party declined a sent quote, or it expired. */
export const closeQuote = sessionContract('POST', '/sales/quotes/:id/close', 'sales:write', {
  input: z.object({ id: idString(), outcome: z.enum(['declined', 'expired']) }), output: z.object({}), errors: ['wrong_status'],
});

const progress = z.enum(['none', 'part', 'all']);
export type OrderProgress = { delivered: z.output<typeof progress> | null; invoiced: z.output<typeof progress> | null; stock: 'ready' | 'waiting' | null; inTransit: boolean };
const order = z.object({
  id: idString(), number: z.string().nullable(), partyId: idString(), partyName: z.string(), quoteId: idString().nullable(),
  businessDate: dateString(), status: z.enum(SALES_ORDER_STATUSES), notes: z.string().nullable(),
  closeReason: z.string().nullable(), amounts,
  // Where its override of the checks stands (auditor-3 on #278): a request waiting, one approved, or neither.
  override: z.enum(['none', 'pending', 'approved']),
  /** True for the bill of a service job (RAD-231), held for an approval or made: the job's own routes complete or drop it, so the order screen says so and offers no edit. */
  fromJob: z.boolean(),
  // RAD-256 (ADR-007 §1), worked out on read: null unless the order is confirmed or closed; `stock` is null unless it's confirmed with
  // goods still to go, and is a hint, not a reservation. Only the word is sent, so no stock key is needed.
  delivered: progress.nullable(), invoiced: progress.nullable(), stock: z.enum(['ready', 'waiting']).nullable(),
  // D-058: a courier has some of what's delivered and no delivered date yet, so the screen says Dispatched.
  inTransit: z.boolean(),
  // Each line's progress (the architect on RAD-112): delivered, net of goods taken back, and invoiced on posted invoices,
  // worked out on read and never stored.
  lines: z.array(lineOut.extend({ delivered: quantityString(), invoiced: quantityString() })), texts: z.array(textIn),
});
/** The agent a sale names (D-055). */
export const agentOut = z.object({ id: idString(), name: z.string() }).nullable();
/** Where an order's goods go, when it isn't the billing address (RAD-254). Its state is the place of supply (CA-08). */
export const shipToIn = z.object({ name: z.string().trim().min(1).max(200), address: z.string().trim().min(1).max(400), stateCode: stateCodeString() });
/** Sent, the ship-to is what's typed; null, the billing address. Left out: a new order copies the party's, a change keeps the order's own, or
 * copies the new party's if the party changed; so someone who can't see addresses never sends one. */
const orderIn = z.object({ partyId: idString(), businessDate: dateString(), notes: notes(), lines: lines(), texts: texts(),
  shipTo: shipToIn.nullable().optional(),
  /** Who earns commission (D-055): null for nobody; left out, a change keeps the order's own. */
  agentId: idString().nullable().optional() });
/** As answered: the address is personal data, as on the party (RAD-40). An online order may have only a state. */
export const shipToOut = z.object({ name: z.string().nullable(), address: pii(z.string().nullable()), stateCode: z.string() }).nullable();
/** `waitingApproval`: a draft whose override is asked for and not yet decided. */
const orderRow = order.omit({ lines: true, texts: true, amounts: true, override: true, fromJob: true }).extend({ total: moneyString().nullable(), waitingApproval: z.boolean() });

/** Orders, newest first, a page at a time. `quoteId` is the orders a quote became (RAD-125's link from a quote). */
export const listOrders = sessionContract('GET', '/sales/orders', 'sales:read', {
  input: listInput(z.object({ status: z.enum(SALES_ORDER_STATUSES).optional(), partyId: idString().optional(), leadId: idString().optional(), quoteId: idString().optional(), delivered: progress.optional(), invoiced: progress.optional(), ...listFilter })),
  output: listOf(orderRow),
});
/** How many orders are in each status, within the principal's scope as the list is: a screen's count cards. A party's
 * own when `partyId` is given. */
export const countOrders = sessionContract('GET', '/sales/order-counts', 'sales:read', {
  input: z.object({ partyId: idString().optional() }),
  output: z.object({ byStatus: z.record(z.enum(SALES_ORDER_STATUSES), z.number().int().nonnegative()) }),
});
/** Drafts waiting to be posted, within the principal's scope as the lists are (Home's waiting counts, RAD-194). */
export const countSalesDrafts = sessionContract('GET', '/sales/draft-counts', 'sales:read', {
  input: z.object({}), output: z.object({ invoices: z.number().int().nonnegative(), deliveries: z.number().int().nonnegative(), toInvoice: z.number().int().nonnegative() }),
});
/** One order with its lines. */
export const getOrder = sessionContract('GET', '/sales/orders/:id', 'sales:read', {
  input: z.object({ id: idString() }),
  output: piiRecord('sales_orders', order.extend({ shipTo: shipToOut, version: momentString(), agent: agentOut }), { seenWith: 'parties:contact' }),
});
/** A new draft order. */
export const createOrder = sessionContract('POST', '/sales/orders', 'sales:write', {
  input: orderIn, output: z.object({ id: idString() }), errors: [...DOCUMENT_ERRORS, 'counter_customer_only', 'not_an_agent'],
});
/** A draft order, rewritten whole; a confirmed one's lines too, through the checks again (§1), refused if they'd need an
 * override (`change_over_checks`): only a draft gets one. */
export const updateOrder = sessionContract('PUT', '/sales/orders/:id', 'sales:write', {
  // `version`: the one `getOrder` answered, which the screen sends so a stale save is refused (RAD-278).
  input: orderIn.extend({ id: idString(), version: momentString().optional() }), output: z.object({}), errors: [...DOCUMENT_ERRORS, 'change_over_checks', 'no_gst_rate', 'order_delivered', 'company_profile_incomplete', 'version_changed', 'party_fixed', 'line_named',
    'period_locked', 'month_filed', 'year_not_open', 'booking_live', 'counter_customer_only', 'quick_bill_held', 'not_an_agent'],
});
/** A draft order, thrown away. */
export const deleteOrder = sessionContract('DELETE', '/sales/orders/:id', 'sales:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status', 'use_job'],
});
/** Confirms a draft after the credit and price checks (M3-07): its number is drawn, last (§3). With an issue it needs an
 * approved override (needs_override, naming each issue). */
export const confirmOrder = sessionContract('POST', '/sales/orders/:id/confirm', 'sales:write', {
  input: z.object({ id: idString() }), output: z.object({ number: z.string() }),
  errors: ['wrong_status', 'date_in_future', 'year_not_open', 'period_locked', 'month_filed', 'needs_override', 'no_gst_rate', 'version_changed',
    'company_profile_incomplete', 'series_full', 'quick_bill_held'],
});
/** Asks for an override of a draft order's issues: someone holding sales:override approves it (RAD-38). */
export const requestOrderOverride = sessionContract('POST', '/sales/orders/:id/override', 'sales:write', {
  input: z.object({ id: idString() }), output: z.object({ id: idString(), versionHash: z.string() }),
  errors: ['wrong_status', 'no_gst_rate', 'company_profile_incomplete'],
});
/** The overrides' approval routes (RAD-38): the pending list, one request, and the decision. */
export const orderOverrideApproval = approvalContracts('sales-order-override', 'sales:override', ['no_gst_rate', 'company_profile_incomplete']);
/** Closes a confirmed order. With lines undelivered it's closed short, and needs a reason (RC-125). */
export const closeOrder = sessionContract('POST', '/sales/orders/:id/close', 'sales:write', {
  input: z.object({ id: idString(), reason: reason().optional() }), output: z.object({ short: z.boolean() }),
  errors: ['wrong_status', 'reason_required', 'booking_live'],
});
/** Cancels a confirmed order nothing has been delivered on, with a reason. */
export const cancelOrder = sessionContract('POST', '/sales/orders/:id/cancel', 'sales:write', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}),
  errors: ['wrong_status', 'order_delivered', 'booking_live'],
});
