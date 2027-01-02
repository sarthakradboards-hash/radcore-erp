// What a booking means to the documents around it (M3-13, RAD-117, RC-122; the architect's rulings): its order can't be
// rewritten, cancelled or closed short while it's live (`booking_live`); its line's delivery locks it in the documents
// step, before the units, and marks it delivered; a cancelled delivery puts it back to booked, with the unit that came
// back promised to the line again; a posted return puts it back to booked holding no unit, as that one waits in a
// rejects place, and cancelling the return makes it delivered again.
// E7's exemption (the architect on RAD-117, on delivered.ts's terms): these read past the principal's own bookings,
// since someone delivering, changing an order or posting an invoice may hold no bookings key. Each is keyed by an order,
// order lines, an invoice or a lead the calling service already has in scope, and answers only booleans, counts and ids: no booking row leaves here.
import { deliveryLines, invoiceLines, invoices, salesOrderLines, salesOrders, salesTx, vehicleBookings } from '@radcore/db/sales';
import { dec } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { postUnitEvents, unitFor } from '@radcore/lib-stock';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { unpaidOf } from './credit-notes.ts';
import { netDelivered } from './delivered.ts';
import type { Named } from './kept-lines.ts';

/** A live booking as the documents around it see it: its id, its line and item, and whether it's delivered. */
export type LiveBooking = Readonly<{ id: string; orderLineId: string; itemId: string; delivered: boolean }>;

/** The live (not cancelled) bookings of these order lines, locked `ORDER BY id FOR UPDATE`. Answers ids and a flag. */
export async function lockLiveBookings(ctx: Ctx, orderLineIds: readonly string[]): Promise<LiveBooking[]> {
  if (orderLineIds.length === 0) return [];
  const rows = await salesTx(ctx).select({ id: vehicleBookings.id, orderLineId: vehicleBookings.orderLineId, itemId: vehicleBookings.itemId,
    status: vehicleBookings.status }).from(vehicleBookings)
    .where(and(inArray(vehicleBookings.orderLineId, [...new Set(orderLineIds)]), ne(vehicleBookings.status, 'cancelled')))
    .orderBy(asc(vehicleBookings.id)).for('update');
  return rows.map((r) => ({ id: r.id, orderLineId: r.orderLineId, itemId: r.itemId, delivered: r.status === 'delivered' }));
}

/** The live bookings (or only the delivered ones) on the lines an invoice bills, by id (RAD-278). */
export async function billedBookings(ctx: Ctx, invoiceId: string, deliveredOnly = false): Promise<string[]> {
  return (await salesTx(ctx).select({ id: vehicleBookings.id }).from(invoiceLines).innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId))
    .innerJoin(vehicleBookings, and(eq(vehicleBookings.orderLineId, deliveryLines.orderLineId), isNull(vehicleBookings.cancelledOn)))
    .where(and(eq(invoiceLines.invoiceId, invoiceId), deliveredOnly ? eq(vehicleBookings.status, 'delivered') : undefined))
    .orderBy(asc(vehicleBookings.id))).map((r) => r.id);
}

/** Why nothing of a booking's advance may be paid back, or null (RAD-278): a cancelled one may; a delivered one once
 * posted invoices bill its line and none has money left to pay, as that is where the advance goes first. */
export async function noRefund(ctx: Ctx, b: { status: string; orderLineId: string }): Promise<string | null> {
  if (b.status === 'cancelled') return null;
  if (b.status === 'booked') return 'This booking is still booked: cancel it to refund the advance';
  const billing = await salesTx(ctx).select({ id: invoices.id, total: invoices.total }).from(invoiceLines)
    .innerJoin(invoices, and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.status, 'posted')))
    .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId))
    .where(eq(deliveryLines.orderLineId, b.orderLineId));
  if (billing.length === 0) return 'This booking isn’t invoiced yet: its invoice takes the advance first';
  for (const i of billing) {
    if (dec(await unpaidOf(ctx, { table: 'invoices', id: i.id, total: i.total! })).gt(0)) {
      return 'Its invoice still has money to pay: apply the advance to it first';
    }
  }
  return null;
}

/** Whether a lead has a live booking besides `exceptId`, whoever made it: only then does it stay converted (RC-127).
 * Answers a boolean. */
export async function otherLiveBooking(ctx: Ctx, leadId: string, exceptId?: string): Promise<boolean> {
  const [other] = await salesTx(ctx).select({ id: vehicleBookings.id }).from(vehicleBookings).where(and(eq(vehicleBookings.leadId, leadId),
    exceptId === undefined ? undefined : ne(vehicleBookings.id, exceptId), ne(vehicleBookings.status, 'cancelled'))).limit(1);
  return other !== undefined;
}

/** The order's lines something still names by id: a live booking, or a cancelled booking or delivery. Draft and posted
 * deliveries are refused before this is asked. Answers line ids and a word each. */
export async function namedLines(ctx: Ctx, orderId: string): Promise<Map<string, Named>> {
  const tx = salesTx(ctx);
  const sent = await tx.select({ line: deliveryLines.orderLineId }).from(deliveryLines)
    .innerJoin(salesOrderLines, eq(salesOrderLines.id, deliveryLines.orderLineId)).where(eq(salesOrderLines.orderId, orderId));
  const booked = await tx.select({ line: vehicleBookings.orderLineId, status: vehicleBookings.status }).from(vehicleBookings)
    .where(eq(vehicleBookings.orderId, orderId));
  const named = new Map<string, Named>([...sent, ...booked].map((r) => [r.line, 'past']));
  for (const b of booked) if (b.status !== 'cancelled') named.set(b.line, 'live');
  return named;
}

const NEXT_STEP = {
  cancel: 'cancel its booking first, so its advance is explained',
  close: 'cancel its booking first, so its advance is explained',
} as const;

/** Refused while a booking still holds a unit for a line of the order (to cancel it or close it short). Names the line, not the booking: the caller may hold no bookings key.
 * Answers nothing, or refuses. */
export async function refuseWhileBooked(ctx: Ctx, orderId: string, change: keyof typeof NEXT_STEP): Promise<void> {
  const [live] = await salesTx(ctx).select({ lineNo: salesOrderLines.lineNo }).from(vehicleBookings)
    .innerJoin(salesOrderLines, eq(salesOrderLines.id, vehicleBookings.orderLineId))
    .where(and(eq(vehicleBookings.orderId, orderId), eq(vehicleBookings.status, 'booked')))
    .orderBy(asc(salesOrderLines.lineNo)).limit(1);
  if (live !== undefined) {
    throw new AppError('booking_live', `Line ${String(live.lineNo)} has a vehicle booked on it: ${NEXT_STEP[change]}`);
  }
}

/** The order lines a delivery of `lines` finishes: what was delivered before, with this, reaches what was ordered.
 * Reads no booking: answers order line ids. */
export async function linesDone(ctx: Ctx, lines: readonly { orderLineId: string; qty: string }[]): Promise<string[]> {
  if (lines.length === 0) return [];
  const ids = [...new Set(lines.map((l) => l.orderLineId))];
  const ordered = await salesTx(ctx).select({ id: salesOrderLines.id, qty: salesOrderLines.qty }).from(salesOrderLines)
    .where(inArray(salesOrderLines.id, ids));
  const before = await netDelivered(ctx, ids);
  return ordered.filter((o) => dec(before.get(o.id) ?? '0')
    .plus(lines.filter((l) => l.orderLineId === o.id).reduce((s, l) => s.plus(dec(l.qty)), dec('0'))).gte(dec(o.qty))).map((o) => o.id);
}

/** Whether an order can still take a unit: a confirmed one. Answers a boolean. */
export async function takesUnit(ctx: Ctx, orderId: string): Promise<boolean> {
  const [order] = await salesTx(ctx).select({ status: salesOrders.status }).from(salesOrders).where(eq(salesOrders.id, orderId));
  return order?.status === 'confirmed';
}

/** A delivery's finished booked lines: their bookings are delivered, each showing the unit that left. Answers nothing. */
export async function bookingsDelivered(ctx: Ctx, bookings: readonly LiveBooking[], done: readonly string[],
  sent: readonly { orderLineId: string; serials: readonly string[] }[]): Promise<void> {
  for (const b of bookings.filter((x) => !x.delivered && done.includes(x.orderLineId))) {
    const serialNo = sent.find((l) => l.orderLineId === b.orderLineId)?.serials[0];
    await salesTx(ctx).update(vehicleBookings).set({ status: 'delivered', ...(serialNo === undefined ? {} : { serialNo }) })
      .where(eq(vehicleBookings.id, b.id));
  }
}

const NO_CHECKLIST = { checklistInspected: false, checklistBriefed: false, checklistWarranty: false, checklistPhotoId: null, checklistNoteId: null };

/** A posted return's booked lines: each delivered booking is booked again with no unit held, and its checklist starts
 * again for the next delivery. Answers nothing. */
export async function bookingsReturned(ctx: Ctx, bookings: readonly LiveBooking[], back: readonly { orderLineId: string; serials: readonly string[] }[]): Promise<void> {
  for (const b of bookings.filter((x) => x.delivered)) {
    const serialNo = back.find((l) => l.orderLineId === b.orderLineId)?.serials[0];
    if (serialNo === undefined) continue;
    await salesTx(ctx).update(vehicleBookings).set({ status: 'booked', serialNo, ...NO_CHECKLIST }).where(eq(vehicleBookings.id, b.id));
  }
}

/** A cancelled return's booked lines: each booking is delivered again with the unit going back out, unless a unit has been chosen for it since, as
 * releasing that here would lock it out of ADR-006's order. Answers nothing, or refuses. */
export async function bookingsGoneAgain(ctx: Ctx, bookings: readonly LiveBooking[], out: readonly { orderLineId: string; serials: readonly string[] }[]): Promise<void> {
  for (const b of bookings.filter((x) => !x.delivered)) {
    const [row] = await salesTx(ctx).select({ serialNo: vehicleBookings.serialNo }).from(vehicleBookings).where(eq(vehicleBookings.id, b.id));
    const { unit } = await unitFor(ctx, b.itemId, row?.serialNo ?? '');
    if (unit?.promisedTo === b.orderLineId) {
      throw new AppError('booking_live', 'A unit is held for this booking since the return: cancel the booking first');
    }
    // Not the one it names now, which a later delivery and return may have left there.
    const serialNo = out.find((l) => l.orderLineId === b.orderLineId)?.serials[0];
    await salesTx(ctx).update(vehicleBookings).set({ status: 'delivered', ...(serialNo === undefined ? {} : { serialNo }) })
      .where(eq(vehicleBookings.id, b.id));
  }
}

/** A cancelled delivery's booked lines: each booking is booked again, holding the unit that came back on its line.
 * Answers nothing. */
export async function bookingsBack(ctx: Ctx, doc: { sourceTable: string; sourceId: string; businessDate: string },
  bookings: readonly LiveBooking[], back: readonly { orderLineId: string; serials: readonly string[] }[]): Promise<void> {
  for (const b of bookings.filter((x) => x.delivered)) {
    const serialNo = back.find((l) => l.orderLineId === b.orderLineId)?.serials[0];
    if (serialNo === undefined) continue;
    await postUnitEvents(ctx, { ...doc, changes: [{ kind: 'reserved', itemId: b.itemId, serialNo, promisedTo: b.orderLineId }] });
    await salesTx(ctx).update(vehicleBookings).set({ status: 'booked', serialNo }).where(eq(vehicleBookings.id, b.id));
  }
}
