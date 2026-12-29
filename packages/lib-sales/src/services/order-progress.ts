// What an order shows beside its status (RAD-256, ADR-007 §1), worked out on read and never stored: how much is delivered and billed
// (v_order_progress), and whether there's free stock now for what's still to go. The stock word is a hint, not a reservation.
import { salesOrderLines, salesTx } from '@radcore/db/sales';
import { vOrderProgress } from '@radcore/db/views';
import { dec } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { freeStock } from '@radcore/lib-stock';
import { inArray } from 'drizzle-orm';
import type { OrderProgress } from '../contract.ts';
import { netDelivered } from './delivered.ts';

type Order = Readonly<{ id: string; status: string }>;

/** Each order's `delivered`, `invoiced` (null unless confirmed or closed) and `stock` (null unless confirmed with stocked goods still to
 * go), in the order given, with one stock read however many there are. The caller has already scoped the orders. */
export async function withProgress<T extends Order>(ctx: Ctx, orders: readonly T[]): Promise<(T & OrderProgress)[]> {
  const ids = orders.map((o) => o.id);
  const progress = ids.length === 0 ? [] : await salesTx(ctx).select().from(vOrderProgress).where(inArray(vOrderProgress.orderId, ids));
  const stock = await stockWords(ctx, orders.filter((o) => o.status === 'confirmed').map((o) => o.id));
  return orders.map((o) => {
    const p = progress.find((x) => x.orderId === o.id);
    return { ...o, delivered: (p?.delivered ?? null) as OrderProgress['delivered'], invoiced: (p?.invoiced ?? null) as OrderProgress['invoiced'],
      stock: stock.get(o.id) ?? null };
  });
}

/** Ready or waiting for each confirmed order with stocked goods still to go: quantities are added up per item first, so two lines
 * of one item need stock for both, and a unit booked for one of the order's own lines counts for it. */
async function stockWords(ctx: Ctx, orderIds: readonly string[]): Promise<Map<string, 'ready' | 'waiting'>> {
  if (orderIds.length === 0) return new Map();
  const lines = await salesTx(ctx).select({ id: salesOrderLines.id, orderId: salesOrderLines.orderId, itemId: salesOrderLines.itemId,
    qty: salesOrderLines.qty }).from(salesOrderLines).where(inArray(salesOrderLines.orderId, [...orderIds]));
  const gone = await netDelivered(ctx, lines.map((l) => l.id));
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
