// What an order shows beside its status (RAD-256, ADR-007 §1), worked out on read and never stored: how much is delivered and billed, from
// delivered.ts's per-line figures, and whether there's free stock now for what's still to go. The stock word is a hint, not a reservation.
import { deliveries, deliveryCouriers, salesOrderLines, salesTx } from '@radcore/db/sales';
import { dec } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { freeStock } from '@radcore/lib-stock';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { OrderProgress } from '../contract.ts';
import { invoicedOf, netDelivered } from './delivered.ts';

type Order = Readonly<{ id: string; status: string }>;
type Line = { id: string; orderId: string; itemId: string; qty: string };

/** Each order's `delivered`, `invoiced` (null unless confirmed or closed) and `stock` (null unless confirmed with stocked goods still to
 * go), in the order given, reading the same number of times however many there are. The caller has already scoped the orders. */
export async function withProgress<T extends Order>(ctx: Ctx, orders: readonly T[]): Promise<(T & OrderProgress)[]> {
  const shown = orders.filter((o) => o.status === 'confirmed' || o.status === 'closed');
  const lines: Line[] = shown.length === 0 ? [] : await salesTx(ctx).select({ id: salesOrderLines.id, orderId: salesOrderLines.orderId,
    itemId: salesOrderLines.itemId, qty: salesOrderLines.qty }).from(salesOrderLines)
    .where(inArray(salesOrderLines.orderId, shown.map((o) => o.id)));
  const ids = lines.map((l) => l.id);
  const delivered = await netDelivered(ctx, ids);
  const invoiced = await invoicedOf(ctx, ids);
  const confirmed = new Set(shown.filter((o) => o.status === 'confirmed').map((o) => o.id));
  const stock = await stockWords(ctx, lines.filter((l) => confirmed.has(l.orderId)), delivered);
  const word = (mine: readonly Line[], done: ReadonlyMap<string, string>) => {
    if (mine.length === 0) return null;
    if (mine.every((l) => dec(done.get(l.id) ?? '0').gte(l.qty))) return 'all';
    return mine.every((l) => dec(done.get(l.id) ?? '0').lte('0')) ? 'none' : 'part';
  };
  // D-058: the orders with a posted delivery a courier still has.
  const away = new Set((shown.length === 0 ? [] : await salesTx(ctx).selectDistinct({ id: deliveries.orderId }).from(deliveries)
    .innerJoin(deliveryCouriers, eq(deliveryCouriers.deliveryId, deliveries.id))
    .where(and(inArray(deliveries.orderId, shown.map((o) => o.id)), eq(deliveries.status, 'posted'), isNull(deliveryCouriers.deliveredOn)))).map((d) => d.id));
  const byOrder = Map.groupBy(lines, (l) => l.orderId);
  return orders.map((o) => {
    const mine = byOrder.get(o.id) ?? [];
    return { ...o, delivered: word(mine, delivered), invoiced: word(mine, invoiced), stock: stock.get(o.id) ?? null, inTransit: away.has(o.id) };
  });
}

/** Ready or waiting for each confirmed order with stocked goods still to go: quantities are added up per item first, so two lines
 * of one item need stock for both, and a unit booked for one of the order's own lines counts for it. */
async function stockWords(ctx: Ctx, lines: readonly Line[], gone: ReadonlyMap<string, string>): Promise<Map<string, 'ready' | 'waiting'>> {
  const left = lines.map((l) => ({ ...l, left: dec(l.qty).minus(dec(gone.get(l.id) ?? '0')) })).filter((l) => l.left.gt(0));
  const free = await freeStock(ctx, left.map((l) => l.itemId));
  const words = new Map<string, 'ready' | 'waiting'>();
  for (const [orderId, mine] of Map.groupBy(left, (l) => l.orderId)) {
    const stocked = mine.filter((l) => free.has(l.itemId));
    if (stocked.length === 0) continue;
    const short = [...Map.groupBy(stocked, (l) => l.itemId)].some(([itemId, same]) => {
      const f = free.get(itemId)!;
      const own = lines.filter((l) => l.orderId === orderId).reduce((n, l) => n + (f.held.get(l.id) ?? 0), 0);
      return same.reduce((s, l) => s.plus(l.left), dec('0')).gt(dec(f.qty).plus(own));
    });
    words.set(orderId, short ? 'waiting' : 'ready');
  }
  return words;
}
