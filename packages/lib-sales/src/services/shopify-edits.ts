// A Shopify order edited after it was made (M7-03, RAD-201; ADR-013 §3, §5, §8; D-21): events apply in Shopify's own `updated_at`
// order, an older one recorded and skipped (an equal one is applied again: two edits in one second both count, and a repeat changes nothing). An order not yet taken is tried again on the newest payload. A confirmed
// order with nothing delivered takes the change through its own checks (changeOrder), the lines and the ship-to together, or the
// edit is held for a person with its reasons and the order left as it was. Once goods have gone, any edit is held, never applied.
import { channelOrders, salesOrders, salesTx } from '@radcore/db/sales';
import { lockPeriod } from '@radcore/lib-accounts';
import { dec, roundMoney, sum } from '@radcore/lib-common';
import { noteChannelVariants } from '@radcore/lib-stock';
import { type ShopifyOrder } from '@radcore/lib-integrations';
import { AppError, holdTurn, type Ctx, type WebhookDelivery } from '@radcore/lib-platform';
import { and, eq } from 'drizzle-orm';
import { hasDeliveries, orderDelivered } from './delivered.ts';
import { changeOrder, getOrderById, lockOrder } from './orders.ts';
import {
  CHANNEL, Hold, noteEvent, orderTurn, parse, settle, shopLines, shopMismatch, takeOrder, takeShopifyOrder, type Reason,
} from './shopify-orders.ts';
import { receiveOnlinePayments } from './shopify-payments.ts';

const AFTER_DELIVERY: Reason = { code: 'edit_after_delivery', message: 'Shopify changed an order whose goods have gone: change it by hand, or credit it, then reject this hold' };

/** The edit applied to the confirmed order, or the reasons it can't be: the order's own checks refuse, or Shopify's figures
 * differ from GST's by more than ₹1. Unchanged lines and ship-to touch nothing but what was paid. */
async function applyEdit(ctx: Ctx, orderId: string, o: ShopifyOrder): Promise<{ reasons: Reason[] } | null> {
  const reasons: Reason[] = [];
  const mapped = await noteChannelVariants(ctx, CHANNEL, o.lines.flatMap((l) => (l.variantId === null ? [] : [{ externalId: l.variantId, sku: l.sku, title: l.title }])));
  const unmapped = o.lines.filter((l) => l.variantId === null || mapped.get(l.variantId) == null);
  if (unmapped.length > 0) reasons.push({ code: 'unmapped_variant', message: `Not mapped to an item yet: ${unmapped.map((l) => l.sku ?? l.title).join(', ')}` });
  if (o.currency !== 'INR') reasons.push({ code: 'currency', message: `The order is in ${o.currency}: RadCore takes rupee orders only` });
  if (o.shipTo.stateCode === null) reasons.push({ code: 'unknown_state', message: 'The delivery state isn’t one RadCore knows' });
  if (reasons.length > 0 || o.shipTo.stateCode === null) return { reasons };
  const stateCode = o.shipTo.stateCode;
  try {
    await salesTx(ctx).transaction(async () => {
      await lockOrder(ctx, orderId);
      // A draft delivery, or one being made now, fixes the lines too: held, as a posted one is, before anything is written.
      if (await hasDeliveries(ctx, orderId)) throw new Hold([AFTER_DELIVERY]);
      const order = await getOrderById(ctx, { id: orderId });
      const lines = await shopLines(ctx, o, o.lines.map((l) => mapped.get(l.variantId ?? '') ?? ''), order.businessDate);
      const same = lines.length === order.lines.length && lines.every((l, n) => {
        const was = order.lines[n];
        return was !== undefined && was.itemId === l.itemId && dec(was.qty).eq(l.qty) && dec(was.rate).eq(l.rate);
      }) && order.amounts.placeOfSupply === stateCode;
      const paid = sum(o.lines.map((l) => dec(l.price).times(String(l.qty)).minus(l.discount)));
      await salesTx(ctx).update(salesOrders).set({ shipToName: o.shipTo.name, shipToAddress: o.shipTo.address, shipToStateCode: stateCode,
        paidOnline: o.prepaid ? roundMoney(paid) : null }).where(eq(salesOrders.id, orderId));
      if (same) return;
      const found = await shopMismatch(ctx, o, order.partyId, order.businessDate, lines, stateCode);
      if (found.length > 0) throw new Hold(found);
      await changeOrder(ctx, { id: orderId, partyId: order.partyId, businessDate: order.businessDate, notes: order.notes, lines });
    });
    return null;
  } catch (e) {
    if (e instanceof Hold) return { reasons: e.reasons };
    if (e instanceof AppError) return { reasons: e.issues.length > 0 ? e.issues.map((i) => ({ code: i.code, message: i.message })) : [{ code: e.code, message: e.message }] };
    throw e;
  }
}

/** The update job (a Shopify orders/updated). */
export async function takeShopifyUpdate(ctx: Ctx, delivery: WebhookDelivery): Promise<void> {
  const o = parse(delivery);
  if (o === null) return;
  await lockPeriod(ctx); // the period first, then this order's turn, then the channel row (ADR-006 §1)
  await holdTurn(ctx, orderTurn(o.externalId));
  const tx = salesTx(ctx);
  const [row] = await tx.select({ id: channelOrders.id, status: channelOrders.status, orderId: channelOrders.orderId, at: channelOrders.sourceUpdatedAt })
    .from(channelOrders).where(and(eq(channelOrders.channel, CHANNEL), eq(channelOrders.externalId, o.externalId))).for('update');
  // Before any create: the first event makes the row, as a create does (the body is the same order).
  if (row === undefined) return takeShopifyOrder(ctx, delivery);
  const note = (outcome: 'applied' | 'held' | 'stale') => noteEvent(ctx, row.id, 'orders/updated', delivery, o.updatedAt, outcome);
  // shortcut: an equal updated_at applies again, so a delayed retry of the earlier of two edits made in the same second can overwrite the later; no version field orders them, upgrade if Shopify gives one.
  if (o.updatedAt < row.at || o.cancelled || row.status === 'cancelled' || row.status === 'rejected') return note('stale');
  const set = (change: Partial<typeof channelOrders.$inferInsert>) => tx.update(channelOrders).set({ sourceUpdatedAt: o.updatedAt, deliveryId: delivery.id,
    label: o.label, customerName: o.name, shopTotal: sum(o.lines.map((l) => dec(l.price).times(String(l.qty)).minus(l.discount))).toFixed(2), ...change })
    .where(eq(channelOrders.id, row.id));
  if (row.orderId === null) {
    // Never taken: tried again on the newest payload, which is also what a person releases.
    const result = await takeOrder(ctx, o, false);
    await set({});
    await settle(ctx, row.id, result);
    if ('orderId' in result) await receiveOnlinePayments(ctx, o.externalId);
    return note('orderId' in result ? 'applied' : 'held');
  }
  if ((await orderDelivered(ctx, row.orderId)).any) {
    await set({ status: 'held', holdReasons: [AFTER_DELIVERY] });
    return note('held');
  }
  const refused = await applyEdit(ctx, row.orderId, o);
  await set(refused === null ? { status: 'taken', holdReasons: [] } : { status: 'held', holdReasons: refused.reasons });
  return note(refused === null ? 'applied' : 'held');
}
