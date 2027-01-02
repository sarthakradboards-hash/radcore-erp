// Cancelling a posted delivery or delivery return (M3-10, RAD-114; ADR-007 §6; ADR-006 §4, §6), under deliveries:cancel
// (the architect's ruling). Its stock is mirrored through the stock engine, at the values it moved at, in the same
// batches, with its units moved back (reverseStock), and its entries through lib-accounts, its own and any revaluation
// (reverseEntriesOf), each dated the cancellation's day. Nothing is deleted.
// - A delivery is cancelled only while nothing on it is invoiced or taken back: those are cancelled first. An order its
//   deliveries closed opens again, as a return reopens one.
// - A return's goods go back out to the customer, on the same delivery lines; they must still be at the place, and the
//   order line mustn't go over what was ordered. An order every line of which has gone again closes again.
import {
  deliveries, deliveryLines, deliveryReturnLines, deliveryReturns, salesOrderLines, salesOrders, salesTx,
} from '@radcore/db/sales';
import { holdPeriod, reverseEntriesOf } from '@radcore/lib-accounts';
import { dec, type In, type Out } from '@radcore/lib-common';
import { AppError, type Ctx, principalId, today, wrongStatus } from '@radcore/lib-platform';
import { reverseStock } from '@radcore/lib-stock';
import { eq } from 'drizzle-orm';
import type { cancelDelivery, cancelDeliveryReturn } from '../contract.ts';
import { deliveryOf } from './deliveries.ts';
import { freedOn, netDelivered, orderDelivered, picksOf, returnedOf } from './delivered.ts';
import { swapsOf } from './swapped.ts';
import { bookingsBack, bookingsGoneAgain, lockLiveBookings } from './booking-holds.ts';
import { returnOf } from './delivery-returns.ts';
import { checkDate, checkFreed } from './document-rules.ts';

const cancelled = (ctx: Ctx, reason: string, cancelEntryId: string | undefined) => {
  if (cancelEntryId === undefined) throw new Error('a posted document has an entry to reverse');
  return { status: 'cancelled', cancelledAt: new Date(), cancelledBy: principalId(ctx.principal), cancelReason: reason, cancelEntryId };
};

/** The order, locked after its delivery (ADR-006 §1), within the principal's sight (sales:read). */
async function lockedOrder(ctx: Ctx, orderId: string) {
  const [order] = await salesTx(ctx).select({ status: salesOrders.status, closeReason: salesOrders.closeReason, owner: salesOrders.createdBy, source: salesOrders.source })
    .from(salesOrders).where(eq(salesOrders.id, orderId)).for('update');
  if (order === undefined) throw new Error(`order ${orderId} is gone`);
  ctx.see('sales:read', { owner: order.owner });
  return order;
}

/** An order its deliveries closed (no reason) opens again when a line is back below what was ordered, and closes
 * again when every line has gone; one a person closed short stays as it is (ADR-007 §1). */
async function settleOrder(ctx: Ctx, orderId: string, order: { status: string; closeReason: string | null }) {
  if (order.closeReason !== null || (order.status !== 'closed' && order.status !== 'confirmed')) return;
  const { all } = await orderDelivered(ctx, orderId);
  const status = all ? 'closed' : 'confirmed';
  if (status !== order.status) await salesTx(ctx).update(salesOrders).set({ status }).where(eq(salesOrders.id, orderId));
}

/** POST /sales/deliveries/:id/cancel (deliveries:cancel). The period, the delivery, its order, then the stock engine's. */
export async function cancelDeliveryNow(ctx: Ctx, { id, businessDate, reason }: In<typeof cancelDelivery>): Promise<Out<typeof cancelDelivery>> {
  await holdPeriod(ctx, businessDate);
  const d = await deliveryOf(ctx, id, 'deliveries:cancel', true);
  if (d.status !== 'posted') throw wrongStatus('delivery', d.status, 'cancelled');
  checkDate(businessDate, today(), { date: d.businessDate, what: 'delivery' });
  const order = await lockedOrder(ctx, d.orderId);
  // A job's parts are fitted for good (ADR-011 §6): the bill is cancelled and made again, never the delivery.
  if (order.source === 'job') throw new AppError('fitted_parts', 'This delivery is a service job’s parts: bill the job again instead of cancelling it');
  const tx = salesTx(ctx);
  const lines = await tx.select({ id: deliveryLines.id, orderLineId: deliveryLines.orderLineId, picks: deliveryLines.picks }).from(deliveryLines)
    .where(eq(deliveryLines.deliveryId, id));
  // A swapped serial (D-068) left on the swap's own movements, which this cancellation wouldn't undo.
  if ((await swapsOf(ctx, lines.map((l) => l.id))).length > 0) {
    throw new AppError('serial_swapped', 'A serial on this delivery was corrected, so it can’t be cancelled: use a delivery return');
  }
  // Its lines' bookings, after the order and before the units (the architect on RAD-117).
  const booked = await lockLiveBookings(ctx, lines.map((l) => l.orderLineId));
  if ([...(await returnedOf(ctx, lines)).values()].some((g) => dec(g.qty).gt(0))) {
    throw new AppError('delivery_in_use', 'Goods on this delivery have been invoiced or taken back: cancel those first');
  }
  checkFreed(businessDate, await freedOn(ctx, lines.map((l) => l.id)));
  await reverseStock(ctx, { sourceTable: 'deliveries', sourceId: id, businessDate });
  // A booked line back: its booking is booked again, holding the unit that came back.
  await bookingsBack(ctx, { sourceTable: 'deliveries', sourceId: id, businessDate }, booked,
    lines.map((l) => ({ orderLineId: l.orderLineId, serials: picksOf(l.picks).serials })));
  const [own] = await reverseEntriesOf(ctx, { source: { table: 'deliveries', id }, businessDate, reason });
  await tx.update(deliveries).set(cancelled(ctx, reason, own?.id)).where(eq(deliveries.id, id));
  await settleOrder(ctx, d.orderId, order);
  return {};
}

/** POST /sales/delivery-returns/:id/cancel (deliveries:cancel). The period, the return, its delivery, the order, then
 * the stock engine's: the goods go back out to the customer at the values they came back at (RC-207). */
export async function cancelDeliveryReturnNow(ctx: Ctx, { id, businessDate, reason }: In<typeof cancelDeliveryReturn>):
  Promise<Out<typeof cancelDeliveryReturn>> {
  await holdPeriod(ctx, businessDate);
  const r = await returnOf(ctx, id, 'deliveries:cancel', true);
  if (r.status !== 'posted') throw wrongStatus('return', r.status, 'cancelled');
  checkDate(businessDate, today(), { date: r.businessDate, what: 'return' });
  const tx = salesTx(ctx);
  const [delivery] = await tx.select({ orderId: deliveries.orderId, owner: deliveries.owner }).from(deliveries)
    .where(eq(deliveries.id, r.deliveryId)).for('update');
  if (delivery === undefined) throw new Error(`delivery ${r.deliveryId} is gone`);
  ctx.see('deliveries:cancel', { owner: delivery.owner });
  const order = await lockedOrder(ctx, delivery.orderId);
  // Its lines' bookings, after the order and before the units (the architect on RAD-117).
  const returned = await tx.select({ orderLineId: deliveryLines.orderLineId, picks: deliveryReturnLines.picks }).from(deliveryReturnLines)
    .innerJoin(deliveryLines, eq(deliveryLines.id, deliveryReturnLines.deliveryLineId)).where(eq(deliveryReturnLines.returnId, id));
  const booked = await lockLiveBookings(ctx, returned.map((l) => l.orderLineId));
  // Going out again mustn't take an order line past what was ordered: a later delivery may have sent it since.
  const back = await tx.select({ orderLineId: deliveryLines.orderLineId, qty: deliveryReturnLines.qty, ordered: salesOrderLines.qty })
    .from(deliveryReturnLines).innerJoin(deliveryLines, eq(deliveryLines.id, deliveryReturnLines.deliveryLineId))
    .innerJoin(salesOrderLines, eq(salesOrderLines.id, deliveryLines.orderLineId)).where(eq(deliveryReturnLines.returnId, id));
  const gone = await netDelivered(ctx, back.map((b) => b.orderLineId));
  for (const [n, b] of back.entries()) {
    if (dec(gone.get(b.orderLineId) ?? '0').plus(dec(b.qty)).gt(dec(b.ordered))) {
      throw new AppError('over_quantity', 'The order has been delivered again since: this would send more than was ordered',
        [{ path: ['lines', n], code: 'over_quantity', message: 'Cancel the later delivery first' }]);
    }
  }
  await bookingsGoneAgain(ctx, booked, returned.map((l) => ({ orderLineId: l.orderLineId, serials: picksOf(l.picks).serials })));
  await reverseStock(ctx, { sourceTable: 'delivery_returns', sourceId: id, businessDate });
  const [own] = await reverseEntriesOf(ctx, { source: { table: 'delivery_returns', id }, businessDate, reason });
  await tx.update(deliveryReturns).set(cancelled(ctx, reason, own?.id)).where(eq(deliveryReturns.id, id));
  await settleOrder(ctx, delivery.orderId, order);
  return {};
}
