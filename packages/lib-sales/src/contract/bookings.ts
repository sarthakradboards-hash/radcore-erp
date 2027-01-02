// Vehicle bookings (M3-13, RAD-117; ADR-007 §5, the architect's rulings on RAD-117), re-exported by ../contract.ts. A
// booking holds one unit for a confirmed order line of quantity 1 and takes its advance as a receipt held for it.
// Cancelling says what becomes of what's left of the advance: refunded in full (bookings:refund_full), in part
// (bookings:refund_part), or left as the customer's credit (RC-127). Like every contract file it imports only zod,
// lib-common and other libraries' contract entries (D5).
import { listFilter, dateString, idString, listInput, listOf, moneyString, reason, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

export const BOOKING_STATUSES = ['booked', 'delivered', 'cancelled'] as const;
const status = z.enum(BOOKING_STATUSES);

/** Money in or out of the customer: how much, from or to which cash or bank account, on which day. */
const money = z.object({ amount: moneyString(), accountId: idString(), businessDate: dateString(),
  narration: z.string().trim().min(1).max(500).optional() });
/** An advance also keeps the money's own trail: a UPI UTR or a cheque number. */
const advanceMoney = money.extend({ reference: z.string().trim().min(1).max(40).optional() });
/** A receipt or refund as lib-accounts answered it: posted with its number, or waiting for an owner past the cash limit. */
const payment = z.object({ id: idString(), status: z.enum(['posted', 'pending_approval']), number: z.string().nullable() });

// What taking or paying back money can refuse (lib-accounts' recordPayment), beyond a booking's own.
// Each records a payment, which draws a number (series_full, RAD-134).
const MONEY_ERRORS = ['date_in_future', 'year_not_open', 'period_locked', 'month_filed', 'unknown_account', 'not_money_account', 'account_inactive',
  'exceeds_receipt', 'date_before_source', 'series_full'] as const;

const bookingRow = z.object({
  id: idString(), number: z.string().nullable(), orderId: idString(), orderLineId: idString(), partyId: idString(), partyName: z.string(),
  itemId: idString(), sku: z.string(), name: z.string(), serialNo: z.string(), leadId: idString().nullable(), businessDate: dateString(), status,
});

/** Bookings, newest first, a page at a time: the principal's own at `own` scope. */
export const listBookings = sessionContract('GET', '/sales/bookings', 'bookings:read', {
  input: listInput(z.object({ status: status.optional(), orderId: idString().optional(), leadId: idString().optional(), partyId: idString().optional(),
    // Delivered bookings whose checklist isn't complete (RC-208, the architect).
    checklist: z.literal('incomplete').optional(), ...listFilter })),
  output: listOf(bookingRow),
});

/** What there is to book (K1, K3): each confirmed order with a line of one numbered unit that has no live booking and
 * isn't fully delivered, newest first, with those lines. `search` is the order's number or the customer; `orderId` asks
 * one order. shortcut: the newest 200 lines, no paging; the search narrows it. */
export const listBookableOrders = sessionContract('GET', '/sales/bookable-orders', 'sales:read', {
  input: listInput(z.object({ orderId: idString().optional(), ...listFilter })),
  output: listOf(z.object({ id: idString(), number: z.string().nullable(), partyName: z.string(), businessDate: dateString(), quoteId: idString().nullable(),
    lines: z.array(z.object({ id: idString(), itemId: idString(), sku: z.string(), name: z.string() })) })),
});

/** One booking, with its advance read live from its held receipts: what it took in, and what's left of it (taken less
 * what's applied to an invoice or refunded, refunds waiting for approval included). `unitCondition` marks a damaged unit
 * booked under stock.sell_damaged_units. Once delivered, its checklist, and whether it's complete (RC-208). */
export const getBooking = sessionContract('GET', '/sales/bookings/:id', 'bookings:read', {
  input: z.object({ id: idString() }),
  output: bookingRow.extend({ cancelReason: z.string().nullable(), advance: z.object({ taken: moneyString(), left: moneyString() }),
    // The order it books, for the page's links and what is left to pay; and the advance's posted receipts.
    order: z.object({ number: z.string().nullable(), total: moneyString().nullable() }), unitId: idString().nullable(),
    receipts: z.array(z.object({ id: idString() })),
    unitCondition: z.string().nullable(),
    // Whether the unit is held for the order line (a returned one isn't), and whether the order can still take one.
    unitHeld: z.boolean(), orderConfirmed: z.boolean(),
    // Whether what is left may be paid back by the refund route (RAD-278).
    refundable: z.boolean(),
    checklist: z.object({ inspected: z.boolean(), briefed: z.boolean(), warrantyRegistered: z.boolean(), photoId: idString().nullable(),
      noteId: idString().nullable(), complete: z.boolean() }) }),
});

/**
 * Books a unit for a confirmed order line of quantity 1 and takes its advance (more than 0). The unit must be one a
 * delivery would take: ours, at a sellable place, new or used, and promised to no one (`unit_held`). The lead it came
 * from, if named, must be one the person may open (else `not_found`), and becomes converted.
 */
export const createBooking = sessionContract('POST', '/sales/bookings', 'bookings:write', {
  input: z.object({ orderLineId: idString(), serialNo: z.string().trim().min(1).max(60), leadId: idString().optional(), advance: advanceMoney }),
  output: z.object({ id: idString(), number: z.string(), receipt: payment }),
  errors: ['wrong_status', 'booking_one_unit', 'not_serialised', 'unit_unavailable', 'unit_held', 'line_booked', 'advance_required',
    'place_not_sellable', 'location_inactive', 'use_job', 'looks_like_card_number', ...MONEY_ERRORS],
});

/** A unit for a live booking that holds none (its delivery was returned), checked and held as a new booking's is. */
export const chooseBookingUnit = sessionContract('POST', '/sales/bookings/:id/unit', 'bookings:write', {
  input: z.object({ id: idString(), serialNo: z.string().trim().min(1).max(60) }), output: z.object({}),
  errors: ['wrong_status', 'not_serialised', 'unit_unavailable', 'unit_held', 'place_not_sellable', 'location_inactive', 'use_job', 'year_not_open',
    'period_locked', 'month_filed'],
});

/** Another advance on a live booking: a receipt held for it, like the first. */
export const addBookingAdvance = sessionContract('POST', '/sales/bookings/:id/advance', 'bookings:write', {
  input: advanceMoney.extend({ id: idString() }), output: payment, errors: ['wrong_status', 'advance_required', 'looks_like_card_number', ...MONEY_ERRORS],
});

/**
 * Cancels a booked (not yet delivered) booking, with a reason: its unit is released, its lead goes back to interested
 * if it has no other live booking, and `refund`, if given, pays back that much of what's left. All of what's left needs
 * bookings:refund_full, less needs bookings:refund_part (refused `forbidden`, saying which). What isn't refunded stays
 * the customer's credit (`credit`). A cash refund past the day's limit waits for an owner (`pending_approval`); the
 * cancellation is done either way.
 */
export const cancelBooking = sessionContract('POST', '/sales/bookings/:id/cancel', 'bookings:write', {
  input: z.object({ id: idString(), businessDate: dateString(), reason: reason(), refund: money.omit({ businessDate: true }).optional() }),
  output: z.object({ refunds: z.array(payment), credit: moneyString() }), errors: ['wrong_status', ...MONEY_ERRORS],
});

/** Later, from a cancelled booking, or a delivered one whose invoice is paid (RAD-278): pays back some or all of what's still held, under the same keys and rule. */
export const refundBooking = sessionContract('POST', '/sales/bookings/:id/refund', 'bookings:write', {
  input: money.extend({ id: idString() }), output: z.object({ refunds: z.array(payment), credit: moneyString() }),
  errors: ['wrong_status', ...MONEY_ERRORS],
});
