// Vehicle bookings (M3-13, RAD-117; ADR-007 §5; the architect's rulings on RAD-117). A booking holds one unit for a
// confirmed order line of quantity 1, promised to that line (a `reserved` unit event, so the stock engine knows the
// hold, RC-122), and takes its advance as a receipt held for it (lib-accounts' recordHeldReceipt), read live.
// - Making one, in ADR-006 §1's order: the period, the order, the booking, the lead, the party, the unit, numbering.
// - Cancelling one says what becomes of what's left of its advance (RC-127): refunded in full under
//   bookings:refund_full, in part under bookings:refund_part, or left as the customer's credit. Each refund is judged
//   against what's left at that moment, under the booking's row lock, after the period's, refunds still waiting for
//   approval counted as gone, so part refunds can't add up to all of it (the architect's two build rules). Then
//   lib-accounts' route-less refundHeld, one refund per receipt, each within its own cap.
// - Its delivery's side (the booking delivered, the hold ended) is in booking-holds.ts.
import { after, salesOrderLines, salesOrders, salesTx, vehicleBookings } from '@radcore/db/sales';
import { listFilterOf, heldLeft, holdParty, holdPeriod, JOURNAL_SERIES, PAYMENT_SERIES, RECEIPT_SERIES, recordHeldReceipt, refundHeld } from '@radcore/lib-accounts';
import { dec, type In, type Out, roundMoney } from '@radcore/lib-common';
import { backToInterested, holdLead, leadConverted } from '@radcore/lib-crm';
import {
  AppError, type Ctx, cursorOf, defineSeries, found, holdSeries, listScope, nextNumber, pageRows, readyFile, rowOf, today, wrongStatus,
} from '@radcore/lib-platform';
import { checkPlace, itemFlags, postUnitEvents, releasePromises, SELL_DAMAGED_UNITS, unitFor } from '@radcore/lib-stock';
import { and, asc, desc, eq, exists, isNull, not, or } from 'drizzle-orm';
import { z } from 'zod';
import type {
  addBookingAdvance, BOOKING_STATUSES, cancelBooking, createBooking, getBooking, listBookableOrders, listBookings, refundBooking, saveBookingChecklist, chooseBookingUnit } from '../contract.ts';
import { BOOKINGS_TABLE as TABLE } from './booking-advance.ts';
import { noRefund, otherLiveBooking, takesUnit } from './booking-holds.ts';
import { bookable } from './booking-rules.ts';
import { netDelivered } from './delivered.ts';
import { checkDate } from './document-rules.ts';
import { labelled } from './document-lines.ts';
import { partyName, partyNames } from './party-names.ts';

type Status = (typeof BOOKING_STATUSES)[number];

/** Bookings' numbers: BK/26-27/00001, drawn when one is made. */
export const BOOKING_SERIES = defineSeries('sales.booking', 'BK', { digits: 5, label: 'Vehicle bookings' });

const heldFor = (id: string) => ({ table: TABLE, id });
const own = { id: vehicleBookings.id, number: vehicleBookings.number, orderId: vehicleBookings.orderId,
  orderLineId: vehicleBookings.orderLineId, itemId: vehicleBookings.itemId, serialNo: vehicleBookings.serialNo,
  leadId: vehicleBookings.leadId, businessDate: vehicleBookings.businessDate, status: vehicleBookings.status };
const header = { ...own, partyId: salesOrders.partyId };
const PAGE_KEY = z.object({ date: z.iso.date(), id: z.uuid() });

/** The booking, locked when it's to be written, within the principal's scope for `permission` (else not_found), with its
 * order's party. Only the booking's row is locked: the order is read apart. */
async function bookingOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(salesTx(ctx).select({ ...own, cancelReason: vehicleBookings.cancelReason, owner: vehicleBookings.createdBy,
    checklistInspected: vehicleBookings.checklistInspected, checklistBriefed: vehicleBookings.checklistBriefed,
    checklistWarranty: vehicleBookings.checklistWarranty, checklistPhotoId: vehicleBookings.checklistPhotoId,
    checklistNoteId: vehicleBookings.checklistNoteId }).from(vehicleBookings).where(eq(vehicleBookings.id, id)), forUpdate, 'There is no such booking');
  const { owner, checklistInspected, checklistBriefed, checklistWarranty, checklistPhotoId, checklistNoteId, ...booking } = row;
  ctx.see(permission, { owner });
  const [order] = await salesTx(ctx).select({ partyId: salesOrders.partyId }).from(salesOrders).where(eq(salesOrders.id, booking.orderId));
  if (order === undefined) throw new Error(`booking ${id}'s order is gone`);
  return { ...booking, partyId: order.partyId, status: booking.status as Status,
    checklist: checklistOf({ checklistInspected, checklistBriefed, checklistWarranty, checklistPhotoId, checklistNoteId }) };
}

/** GET /sales/bookings (bookings:read): newest first, a page at a time, the principal's own when that's their scope. */
export async function listBookingsPage(ctx: Ctx, input: In<typeof listBookings>): Promise<Out<typeof listBookings>> {
  const key = cursorOf(PAGE_KEY, input.after);
  const f = input.filter;
  const rows = await salesTx(ctx).select(header).from(vehicleBookings).innerJoin(salesOrders, eq(salesOrders.id, vehicleBookings.orderId))
    .where(and(
      f.status === undefined ? undefined : eq(vehicleBookings.status, f.status),
      f.orderId === undefined ? undefined : eq(vehicleBookings.orderId, f.orderId),
      f.leadId === undefined ? undefined : eq(vehicleBookings.leadId, f.leadId),
      f.checklist === undefined ? undefined : and(eq(vehicleBookings.status, 'delivered'), incomplete),
      f.partyId === undefined ? undefined : eq(salesOrders.partyId, f.partyId),
      await listFilterOf(ctx, { number: vehicleBookings.number, partyId: salesOrders.partyId, date: vehicleBookings.businessDate }, f),
      listScope(ctx, 'bookings:read', vehicleBookings.createdBy),
      after([vehicleBookings.businessDate, vehicleBookings.id], key && [key.date, key.id], 'desc'),
    )).orderBy(desc(vehicleBookings.businessDate), desc(vehicleBookings.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ date: r.businessDate, id: r.id }));
  const names = await partyNames(ctx, page.map((r) => r.partyId));
  // Each row's item by its SKU and name (labelled, as documents' lines are), so a booking screen needs no getItem.
  return { items: (await labelled(ctx, page)).map((r) => ({ ...r, status: r.status as Status, partyName: names.get(r.partyId) ?? '' })), next };
}

/** GET /sales/bookable-orders (sales:read): the principal's own orders when that's their scope. */
export async function listBookable(ctx: Ctx, input: In<typeof listBookableOrders>): Promise<Out<typeof listBookableOrders>> {
  const tx = salesTx(ctx);
  const f = input.filter;
  const live = tx.select({ id: vehicleBookings.id }).from(vehicleBookings)
    .where(and(eq(vehicleBookings.orderLineId, salesOrderLines.id), isNull(vehicleBookings.cancelledOn)));
  const rows = await tx.select({ id: salesOrders.id, number: salesOrders.number, partyId: salesOrders.partyId, businessDate: salesOrders.businessDate,
    quoteId: salesOrders.quoteId, lineId: salesOrderLines.id, itemId: salesOrderLines.itemId, qty: salesOrderLines.qty })
    .from(salesOrderLines).innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .where(and(eq(salesOrders.status, 'confirmed'), eq(salesOrderLines.qty, '1'), not(exists(live)),
      f.orderId === undefined ? undefined : eq(salesOrders.id, f.orderId),
      await listFilterOf(ctx, { number: salesOrders.number, partyId: salesOrders.partyId, date: salesOrders.businessDate }, f),
      listScope(ctx, 'sales:read', salesOrders.createdBy),
    )).orderBy(desc(salesOrders.businessDate), desc(salesOrders.createdAt), asc(salesOrderLines.id));
  const flags = await itemFlags(ctx, rows.map((r) => r.itemId));
  const gone = await netDelivered(ctx, rows.map((r) => r.lineId));
  // shortcut: every confirmed one-unit line is read, then cut to 200; page it in SQL if the open ones run to thousands.
  const numbered = await labelled(ctx, rows.filter((r) => flags.get(r.itemId)?.serialised === true && !dec(gone.get(r.lineId) ?? '0').gt(0)).slice(0, 200));
  const names = await partyNames(ctx, numbered.map((r) => r.partyId));
  const orders = [...Map.groupBy(numbered, (r) => r.id).values()];
  return { items: orders.map((lines) => {
    const o = lines[0]!;
    return { id: o.id, number: o.number, partyName: names.get(o.partyId) ?? '', businessDate: o.businessDate, quoteId: o.quoteId,
      lines: lines.map((l) => ({ id: l.lineId, itemId: l.itemId, sku: l.sku, name: l.name })) };
  }), next: null };
}

/** A delivered booking's checklist that isn't done (RC-208): any part unticked or missing. */
const incomplete = or(eq(vehicleBookings.checklistInspected, false), eq(vehicleBookings.checklistBriefed, false),
  eq(vehicleBookings.checklistWarranty, false), isNull(vehicleBookings.checklistPhotoId), isNull(vehicleBookings.checklistNoteId));
const checklistOf = (c: { checklistInspected: boolean; checklistBriefed: boolean; checklistWarranty: boolean; checklistPhotoId: string | null;
  checklistNoteId: string | null }) => ({ inspected: c.checklistInspected, briefed: c.checklistBriefed, warrantyRegistered: c.checklistWarranty,
  photoId: c.checklistPhotoId, noteId: c.checklistNoteId, complete: c.checklistInspected && c.checklistBriefed && c.checklistWarranty
    && c.checklistPhotoId !== null && c.checklistNoteId !== null });

/** GET /sales/bookings/:id (bookings:read). */
export async function getBookingById(ctx: Ctx, { id }: In<typeof getBooking>): Promise<Out<typeof getBooking>> {
  const b = await bookingOf(ctx, id, 'bookings:read');
  const { taken, left, receipts } = await heldLeft(ctx, heldFor(id));
  const [order] = await salesTx(ctx).select({ number: salesOrders.number, total: salesOrders.total, status: salesOrders.status, owner: salesOrders.createdBy }).from(salesOrders)
    .where(eq(salesOrders.id, b.orderId));
  // The order's own figures are for who may see the order.
  const mayOrder = ctx.can('sales:read', { owner: order!.owner });
  // The unit as it stands, so a damaged one booked under stock.sell_damaged_units shows as damaged.
  const { unit } = await unitFor(ctx, b.itemId, b.serialNo);
  const [labels] = await labelled(ctx, [{ itemId: b.itemId }]);
  return { ...b, sku: labels?.sku ?? '', name: labels?.name ?? '', partyName: await partyName(ctx, b.partyId), advance: { taken, left },
    unitCondition: unit?.condition ?? null, unitId: unit?.id ?? null,
    unitHeld: unit?.promisedTo === b.orderLineId, refundable: (await noRefund(ctx, b)) === null, orderConfirmed: order!.status === 'confirmed', order: mayOrder ? { number: order!.number, total: order!.total } : { number: null, total: null }, receipts: receipts.map((r) => ({ id: r.id })) };
}

/** PUT /sales/bookings/:id/checklist (bookings:write): a delivered booking's, saved whole; each file must be a ready
 * upload of its own kind, so an import CSV can't stand in for the photo (RC-208). */
export async function saveChecklist(ctx: Ctx, { id, ...c }: In<typeof saveBookingChecklist>): Promise<Out<typeof saveBookingChecklist>> {
  const b = await bookingOf(ctx, id, 'bookings:write', true);
  if (b.status !== 'delivered') throw new AppError('wrong_status', `This booking is ${b.status}: its checklist is kept once it's delivered`);
  if (c.photoId !== null) await readyFile(ctx, 'delivery_photo', c.photoId, { wrongKind: ['photoId'] });
  if (c.noteId !== null) await readyFile(ctx, 'delivery_note', c.noteId, { wrongKind: ['noteId'] });
  const set = { checklistInspected: c.inspected, checklistBriefed: c.briefed, checklistWarranty: c.warrantyRegistered,
    checklistPhotoId: c.photoId, checklistNoteId: c.noteId };
  await salesTx(ctx).update(vehicleBookings).set(set).where(eq(vehicleBookings.id, id));
  return { complete: checklistOf(set).complete };
}

const positive = (amount: string) => {
  if (!dec(amount).gt(0)) throw new AppError('advance_required', 'An advance is more than 0', [{ path: ['amount'], code: 'too_small', message: 'Enter an amount' }]);
};

/** The unit: one a delivery would take, promised to no one, then promised to the booking's order line. Judged under the
 * unit's own lock (§1's step 5, after the party), so a booking or move at the same time waits for it. */
async function holdUnit(ctx: Ctx, b: { id: string; itemId: string; orderLineId: string; serialNo: string; businessDate: string }): Promise<void> {
  const { serialised, unit } = await unitFor(ctx, b.itemId, b.serialNo, { lock: true });
  if (!serialised) throw new AppError('not_serialised', 'Only a serialised item is booked by its unit');
  if (unit === null || unit.locationId === null || !bookable(unit, ctx.settings.get(SELL_DAMAGED_UNITS))) {
    throw new AppError('unit_unavailable', `${b.serialNo} isn’t a unit we can sell`,
      [{ path: ['serialNo'], code: 'unit_unavailable', message: 'Choose a unit of ours, new or used, at a sellable place' }]);
  }
  if (unit.promisedTo !== null) {
    throw new AppError('unit_held', `${b.serialNo} is held for another order`, [{ path: ['serialNo'], code: 'unit_held', message: 'Choose another unit' }]);
  }
  await checkPlace(ctx, unit.locationId, { sellable: true });
  await postUnitEvents(ctx, { sourceTable: TABLE, sourceId: b.id, businessDate: b.businessDate,
    changes: [{ kind: 'reserved', itemId: b.itemId, serialNo: b.serialNo, promisedTo: b.orderLineId }] });
}

/** POST /sales/bookings/:id/unit (bookings:write): a unit for a booked booking that holds none, as one whose delivery was
 * returned. The period, the booking, the unit. */
export async function chooseUnit(ctx: Ctx, { id, serialNo }: In<typeof chooseBookingUnit>): Promise<Out<typeof chooseBookingUnit>> {
  await holdPeriod(ctx, today());
  const b = await bookingOf(ctx, id, 'bookings:write', true);
  if (b.status !== 'booked') throw new AppError('wrong_status', `This booking is ${b.status}: a unit is chosen for a live booking`);
  if (!(await takesUnit(ctx, b.orderId))) throw new AppError('wrong_status', 'This order is no longer confirmed: cancel the booking instead');
  if ((await unitFor(ctx, b.itemId, b.serialNo)).unit?.promisedTo === b.orderLineId) {
    throw new AppError('wrong_status', `This booking holds ${b.serialNo} already`);
  }
  await holdUnit(ctx, { id, itemId: b.itemId, orderLineId: b.orderLineId, serialNo, businessDate: today() });
  await salesTx(ctx).update(vehicleBookings).set({ serialNo }).where(eq(vehicleBookings.id, id));
  return {};
}

/** POST /sales/bookings (bookings:write). */
export async function addBooking(ctx: Ctx, input: In<typeof createBooking>): Promise<Out<typeof createBooking>> {
  const { advance } = input;
  positive(advance.amount);
  checkDate(advance.businessDate, today());
  await holdPeriod(ctx, advance.businessDate);
  const tx = salesTx(ctx);
  // The order, locked, within the principal's sight, then its line.
  const line = await found(tx.select({ orderId: salesOrderLines.orderId, itemId: salesOrderLines.itemId, qty: salesOrderLines.qty })
    .from(salesOrderLines).where(eq(salesOrderLines.id, input.orderLineId)), 'There is no such order line');
  const order = await found(tx.select({ status: salesOrders.status, partyId: salesOrders.partyId, owner: salesOrders.createdBy })
    .from(salesOrders).where(eq(salesOrders.id, line.orderId)).for('update'), 'There is no such order line');
  ctx.see('sales:read', { owner: order.owner });
  // Again under the order's lock: a rewrite committed since the first read may have replaced the line (auditor-2 on #286).
  await found(tx.select({ id: salesOrderLines.id }).from(salesOrderLines).where(eq(salesOrderLines.id, input.orderLineId)), 'There is no such order line');
  if (order.status !== 'confirmed') throw new AppError('wrong_status', `This order is ${order.status}: only a confirmed order's line is booked`);
  // A line that has gone to the customer is not booked again.
  if (dec((await netDelivered(ctx, [input.orderLineId])).get(input.orderLineId) ?? '0').gt(0)) {
    throw new AppError('wrong_status', 'This order line is delivered already');
  }
  if (!dec(line.qty).eq(1)) {
    throw new AppError('booking_one_unit', 'A booking holds one vehicle: book a line of quantity 1',
      [{ path: ['orderLineId'], code: 'booking_one_unit', message: 'Split the line into lines of 1' }]);
  }
  // The booking: one live booking per line, its unique index the lock on the line.
  const [made] = await tx.insert(vehicleBookings).values({ orderId: line.orderId, orderLineId: input.orderLineId, itemId: line.itemId,
    serialNo: input.serialNo, leadId: input.leadId ?? null, businessDate: advance.businessDate })
    .onConflictDoNothing().returning({ id: vehicleBookings.id });
  if (made === undefined) throw new AppError('line_booked', 'This order line is booked already', [{ path: ['orderLineId'], code: 'line_booked', message: 'Cancel its booking first' }]);
  if (input.leadId !== undefined) await leadConverted(ctx, input.leadId, `Booked ${input.serialNo}`);
  await holdParty(ctx, order.partyId);
  await holdUnit(ctx, { id: made.id, itemId: line.itemId, orderLineId: input.orderLineId, serialNo: input.serialNo, businessDate: advance.businessDate });
  // ADR-006 §1 step 6 for a save that posts several documents: every series it draws, the journal first, after the period,
  // order, booking, lead, party and unit (the architect on RAD-115 and RAD-117). Then the advance and the booking's number.
  await holdSeries(ctx, [JOURNAL_SERIES, RECEIPT_SERIES, BOOKING_SERIES]);
  const receipt = await recordHeldReceipt(ctx, { partyId: order.partyId, ...advance }, heldFor(made.id));
  const number = await nextNumber(ctx, BOOKING_SERIES, advance.businessDate);
  await tx.update(vehicleBookings).set({ number }).where(eq(vehicleBookings.id, made.id));
  return { id: made.id, number, receipt };
}

/** POST /sales/bookings/:id/advance (bookings:write): another receipt held for a live booking. */
export async function addAdvance(ctx: Ctx, { id, ...advance }: In<typeof addBookingAdvance>): Promise<Out<typeof addBookingAdvance>> {
  positive(advance.amount);
  checkDate(advance.businessDate, today());
  await holdPeriod(ctx, advance.businessDate);
  const b = await bookingOf(ctx, id, 'bookings:write', true);
  if (b.status !== 'booked') throw new AppError('wrong_status', `This booking is ${b.status}: an advance is taken on a live booking`);
  // Not before the booking it's for (the architect on RAD-117), by the shared rule (date_before_source).
  checkDate(advance.businessDate, today(), { date: b.businessDate, what: 'booking' });
  return recordHeldReceipt(ctx, { partyId: b.partyId, ...advance }, heldFor(id));
}

/**
 * Pays back `amount` of what's left of a booking's advance, its row already locked: which key it needs is judged here
 * against what's left now, refunds waiting for approval counted, then one refund per receipt, oldest first.
 */
async function refundLeft(ctx: Ctx, b: { id: string; partyId: string },
  r: { amount: string; accountId: string; businessDate: string; narration?: string | undefined }) {
  const { left, receipts } = await heldLeft(ctx, heldFor(b.id));
  if (dec(r.amount).gt(left)) {
    throw new AppError('exceeds_receipt', `Only ${left} of the advance is left to refund`,
      [{ path: ['refund', 'amount'], code: 'exceeds_receipt', message: `At most ${left}` }]);
  }
  const key = dec(r.amount).eq(left) ? 'bookings:refund_full' : 'bookings:refund_part';
  if (!ctx.can(key)) {
    throw new AppError('forbidden', key === 'bookings:refund_full' ? 'You can’t refund all of what’s left. Ask an admin if you need to.'
      : 'You can’t refund part of the advance. Ask an admin if you need to.');
  }
  const refunds: Out<typeof refundBooking>['refunds'] = [];
  let rest = dec(r.amount);
  for (const receipt of receipts) {
    if (rest.lte(0)) break;
    const take = dec(receipt.left).lt(rest) ? dec(receipt.left) : rest;
    if (take.lte(0)) continue;
    refunds.push(await refundHeld(ctx, { receiptId: receipt.id, owner: heldFor(b.id), partyId: b.partyId, businessDate: r.businessDate,
      amount: roundMoney(take), accountId: r.accountId, ...(r.narration === undefined ? {} : { narration: r.narration }) }));
    rest = rest.minus(take);
  }
  return refunds;
}

/** POST /sales/bookings/:id/cancel (bookings:write). The period, the booking, its lead, then the refund's and the unit's. */
export async function cancelBookingNow(ctx: Ctx, { id, businessDate, reason, refund }: In<typeof cancelBooking>):
  Promise<Out<typeof cancelBooking>> {
  checkDate(businessDate, today());
  await holdPeriod(ctx, businessDate);
  const b = await bookingOf(ctx, id, 'bookings:write', true);
  if (b.status !== 'booked') throw wrongStatus('booking', b.status, 'cancelled');
  checkDate(businessDate, today(), { date: b.businessDate, what: 'booking' });
  const tx = salesTx(ctx);
  // The lead, locked right after the booking, then judged under that lock: back to interested only when this was its
  // last live booking, so two cancels or a make at the same time take turns (the architect, auditor-2 on #286).
  if (b.leadId !== null) {
    await holdLead(ctx, b.leadId);
    if (!(await otherLiveBooking(ctx, b.leadId, id))) {
      await backToInterested(ctx, b.leadId, `Booking ${b.number ?? ''} cancelled: ${reason}`, businessDate);
    }
  }
  // §1's order for the rest (the architect on RAD-115): the party, then the unit, released, then the refunds' series, the
  // journal first. Releasing after the refunds held the journal's turn while waiting on the unit, against a delivery of it.
  await holdParty(ctx, b.partyId);
  await releasePromises(ctx, { sourceTable: TABLE, sourceId: id, businessDate, orderLineIds: [b.orderLineId] });
  if (refund !== undefined) await holdSeries(ctx, [JOURNAL_SERIES, PAYMENT_SERIES]);
  const refunds = refund === undefined ? [] : await refundLeft(ctx, b, { ...refund, businessDate });
  await tx.update(vehicleBookings).set({ status: 'cancelled', cancelReason: reason, cancelledOn: businessDate }).where(eq(vehicleBookings.id, id));
  return { refunds, credit: (await heldLeft(ctx, heldFor(id))).left };
}

/** POST /sales/bookings/:id/refund (bookings:write): later, from a cancelled booking or an invoiced and paid delivered one. */
export async function refundBookingNow(ctx: Ctx, { id, ...r }: In<typeof refundBooking>): Promise<Out<typeof refundBooking>> {
  checkDate(r.businessDate, today());
  await holdPeriod(ctx, r.businessDate);
  const b = await bookingOf(ctx, id, 'bookings:write', true);
  const why = await noRefund(ctx, b);
  if (why !== null) throw new AppError('wrong_status', why);
  const refunds = await refundLeft(ctx, b, r);
  return { refunds, credit: (await heldLeft(ctx, heldFor(id))).left };
}

