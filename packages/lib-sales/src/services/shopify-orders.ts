// The own Shopify store's orders (M7-02, RAD-197; ADR-013 §2, §3, §5). Each webhook is stored once by lib-platform's intake and
// its job lands here, as a system principal: a create becomes a confirmed sales order through lib-sales' own checks, or is
// HELD for a person (online_orders:review) with its reasons; a cancel before its create makes no order.
// - One row per outside order, (channel, external id): whichever event arrives first makes it, and an older or equal event
//   is recorded and skipped, never applied twice (a replay or a late repeat, RC-067).
// - An order is held, never guessed, when it's a test, a variant has no mapped item (RC-141), the state or phone is
//   unreadable, its total or tax is off lib-gst's by over ₹1 (RC-140), or the order's own checks refuse it. The order and
//   its party are made in a savepoint, so a held order leaves neither.
// shortcut: a payload that doesn't parse is left stored and unprocessed until RAD-196's delivery outcome can show it as refused.
import { channelOrderEvents, channelOrderPayments, channelOrderRefunds, channelOrders, channelPayouts, salesOrders, salesTx } from '@radcore/db/sales';
import { addParty, getPartyById, lockPeriod, partiesWithPhone } from '@radcore/lib-accounts';
import { dec, indiaDate, type In, type Out, normalisePhone, percentString, roundMoney, roundQty, roundRate, sum } from '@radcore/lib-common';
import { gstRateFor } from '@radcore/lib-gst';
import { parseShopifyOrder, parseShopifyTransaction, type ShopifyOrder } from '@radcore/lib-integrations';
import {
  AppError, defineSetting, holdTurn, isoMoment, type Ctx, type JobContract, today, webhookDelivery, webhookDeliveryById, type WebhookDelivery, wrongStatus,
} from '@radcore/lib-platform';
import { itemLabels, noteChannelVariants } from '@radcore/lib-stock';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { closeOnlineOrderRefund, closeOnlinePayout, listOnlineOrders, rejectOnlineOrder, releaseOnlineOrder } from '../contract/online-orders.ts';
import { amountsOf } from './document-amounts.ts';
import { orderDelivered } from './delivered.ts';
import { receiveOnlinePayments } from './shopify-payments.ts';
import { addOrder, cancelOrderNow, confirmOrderNow } from './orders.ts';

/** The store's own address: kept for the Admin API calls of M7-04, and checked against the shape of a Shopify shop's. */
export const SHOPIFY_SHOP_DOMAIN = defineSetting('sales.shopify_shop_domain', z.string().regex(/^([a-z0-9-]+\.myshopify\.com)?$/, 'Enter the shop’s .myshopify.com address'),
  '', { label: 'Shopify shop address', description: 'The store’s own address, like your-shop.myshopify.com. Its secrets are set by the owner, never here.', input: { kind: 'text' } });

/** Each hook's work runs as its own system principal, with the sales and party keys an order needs and nothing else. */
const SHOP_KEYS = ['sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read'] as const;
const hookJob = (name: string): JobContract<{ id: string }> => ({ name, principal: { kind: 'system', name: 'shopify-orders',
  permissions: [...SHOP_KEYS] }, input: webhookDelivery });
/** A person releasing a held order holds online_orders:review, which doesn't carry the order keys (stores has no sales:write): the
 * release makes the order with the job's keys, as the hook would have, while the audit trail still names the person. */
const asShop = (ctx: Ctx): Ctx => ({ ...ctx, can: (p, r) => (SHOP_KEYS as readonly string[]).includes(p) || ctx.can(p, r),
  see: (p, r) => { if (!(SHOP_KEYS as readonly string[]).includes(p)) ctx.see(p, r); } });
export const shopifyOrderJob = hookJob('sales.shopify-order');
export const shopifyCancelJob = hookJob('sales.shopify-cancel');
export const shopifyUpdateJob = hookJob('sales.shopify-update');
export const shopifyPaymentJob = hookJob('sales.shopify-payment');

export type Reason = { code: string; message: string };
/** Thrown inside the savepoint so a held order's party and order roll back; it carries the reasons out. */
export class Hold extends Error {
  reasons: Reason[];
  constructor(reasons: Reason[]) {
    super('held');
    this.reasons = reasons;
  }
}
export const CHANNEL = 'shopify';
/** The turn that makes the order job and the payment job of one Shopify order take turns: each reads what the other wrote only
 * once the other has committed, so a paid order always gets its receipt (RAD-201). */
export const orderTurn = (externalId: string) => `sales.shopify-order:${externalId}`;
const TOLERANCE = '1';
// The store's price already has any discount taken off, so the order's line carries none of its own.
const NO_DISCOUNT = percentString().parse('0');

export async function noteEvent(ctx: Ctx, channelOrderId: string, topic: string, delivery: WebhookDelivery, at: Date, outcome: 'applied' | 'held' | 'stale') {
  await salesTx(ctx).insert(channelOrderEvents).values({ channelOrderId, topic, deliveryId: delivery.id, sourceUpdatedAt: at, outcome });
}

/** The order's lines as the store priced them: what the customer paid per unit after the line's discount; Shopify's India
 * prices include GST, so the rate before it is that over 1 + rate. `ids` are the mapped items, one per line. */
export async function shopLines(ctx: Ctx, o: ShopifyOrder, ids: string[], on: string) {
  const labels = await itemLabels(ctx, ids);
  const lines = [];
  for (const [n, l] of o.lines.entries()) {
    const itemId = ids[n] ?? '';
    const net = dec(l.price).times(String(l.qty)).minus(l.discount).div(String(l.qty));
    const rate = o.taxesIncluded ? net.div(dec('1').plus(dec((await gstRateFor(ctx, labels.get(itemId)?.hsn ?? '', on)).rate).div('100'))) : net;
    lines.push({ itemId, qty: roundQty(String(l.qty), 3), rate: roundRate(rate), discountPercent: NO_DISCOUNT });
  }
  return lines;
}

/** What the store charged against what GST works out for these lines, more than ₹1 apart in value or tax (RC-140). */
export async function shopMismatch(ctx: Ctx, o: ShopifyOrder, partyId: string, on: string, lines: Awaited<ReturnType<typeof shopLines>>, stateCode: string): Promise<Reason[]> {
  const paid = sum(o.lines.map((l) => dec(l.price).times(String(l.qty)).minus(l.discount)));
  const worked = (await amountsOf(ctx, partyId, on, lines, stateCode)).totals;
  const shopTax = sum(o.lines.flatMap((l) => l.tax));
  const shopTaxable = o.taxesIncluded ? paid.minus(shopTax) : paid;
  const found: Reason[] = [];
  if (dec(worked.taxable).minus(shopTaxable).abs().gt(TOLERANCE)) {
    found.push({ code: 'total_mismatch', message: `Shopify’s value before tax is ${shopTaxable.toFixed(2)}; GST works it out as ${worked.taxable}` });
  }
  const ourTax = sum([worked.cgst, worked.sgst, worked.igst].map((t) => t ?? '0'));
  if (ourTax.minus(shopTax).abs().gt(TOLERANCE)) {
    found.push({ code: 'tax_mismatch', message: `Shopify charged tax of ${shopTax.toFixed(2)}; GST works it out as ${ourTax.toFixed(2)}` });
  }
  return found;
}

/** Makes the order and confirms it, or says why it can't be: every reason a person needs, in one list. A released order
 * skips the "test" and "total off" holds (a person has judged them), never the mapping or the order's own checks. */
export async function takeOrder(ctx: Ctx, o: ShopifyOrder, released: boolean): Promise<{ orderId: string } | { reasons: Reason[] }> {
  const reasons: Reason[] = [];
  if (o.test && !released) reasons.push({ code: 'test_order', message: 'Shopify marks this as a test order' });
  const variants = o.lines.flatMap((l) => (l.variantId === null ? [] : [{ externalId: l.variantId, sku: l.sku, title: l.title }]));
  const mapped = await noteChannelVariants(ctx, CHANNEL, variants);
  const unmapped = o.lines.filter((l) => l.variantId === null || mapped.get(l.variantId) == null);
  if (unmapped.length > 0) {
    reasons.push({ code: 'unmapped_variant', message: `Not mapped to an item yet: ${unmapped.map((l) => l.sku ?? l.title).join(', ')}` });
  }
  if (o.currency !== 'INR') reasons.push({ code: 'currency', message: `The order is in ${o.currency ?? 'an unknown currency'}: RadCore takes rupee orders only` });
  const phone = normalisePhone(o.phone ?? '');
  if (phone === undefined) reasons.push({ code: 'no_phone', message: 'The order has no phone number to know the customer by' });
  if (o.shipTo.stateCode === null) reasons.push({ code: 'unknown_state', message: 'The delivery state isn’t one RadCore knows' });
  if (reasons.length > 0 || phone === undefined || o.shipTo.stateCode === null) return { reasons };
  const stateCode = o.shipTo.stateCode;
  try {
    return await salesTx(ctx).transaction(async () => {
      const on = today();
      const partyId = await partyFor(ctx, o, phone, stateCode, released);
      const lines = await shopLines(ctx, o, o.lines.map((l) => mapped.get(l.variantId ?? '') ?? ''), on);
      const { id: orderId } = await addOrder(ctx, { partyId, businessDate: on, notes: `Shopify order ${o.label ?? o.externalId}`, lines });
      const paid = sum(o.lines.map((l) => dec(l.price).times(String(l.qty)).minus(l.discount)));
      // paid_online counts what the store took as paid for the credit check; the receipt itself comes with M7-03 (RC-138).
      await salesTx(ctx).update(salesOrders).set({ shipToName: o.shipTo.name, shipToAddress: o.shipTo.address, shipToStateCode: stateCode,
        paidOnline: o.prepaid ? roundMoney(paid) : null })
        .where(eq(salesOrders.id, orderId));
      if (!released) {
        const found = await shopMismatch(ctx, o, partyId, on, lines, stateCode);
        if (found.length > 0) throw new Hold(found);
      }
      await confirmOrderNow(ctx, { id: orderId });
      return { orderId };
    });
  } catch (e) {
    if (e instanceof Hold) return { reasons: e.reasons };
    // A refusal by the order's own rules (a credit or price check, a missing rate, a locked period) is a reason, not a crash.
    if (e instanceof AppError) return { reasons: e.issues.length > 0 ? e.issues.map((i) => ({ code: i.code, message: i.message })) : [{ code: e.code, message: e.message }] };
    throw e;
  }
}

/** The one place that chooses the customer (ADR-013 §5, held never guessed). No party has the phone: a new plain customer, in the
 * shipping state. One that is plainly a retail customer (only that kind, no GSTIN, no credit) is the shopper again. Anything else
 * (a dealer, a GSTIN, credit, several parties) is held, since a phone typed at checkout proves nothing; a person who released it
 * has judged a single match. */
async function partyFor(ctx: Ctx, o: ShopifyOrder, phone: string, stateCode: string, released: boolean): Promise<string> {
  const found = await partiesWithPhone(ctx, phone);
  const [only] = found;
  if (only === undefined) {
    return (await addParty(ctx, { name: o.shipTo.name ?? o.name ?? 'Online customer', kinds: ['customer'],
      gstin: null, pan: null, composition: false, stateCode, phone, email: o.email, addressLine1: o.shipTo.address?.slice(0, 200) ?? null,
      addressLine2: null, city: o.shipTo.city, pincode: o.shipTo.pincode !== null && /^[1-9][0-9]{5}$/.test(o.shipTo.pincode) ? o.shipTo.pincode : null })).id;
  }
  if (found.length === 1) {
    const p = await getPartyById(ctx, { id: only.id });
    if (released || (p.kinds.length === 1 && p.kinds[0] === 'customer' && p.gstin === null && p.creditLimit === null)) return only.id;
  }
  throw new Hold([{ code: 'party_unsure', message: found.length > 1 ? 'Several parties have this phone: a person must say which is the customer'
    : 'A party with this phone is a dealer or has a GSTIN or credit: a person must confirm it is the customer' }]);
}

/** The create job (a Shopify orders/create). */
export async function takeShopifyOrder(ctx: Ctx, delivery: WebhookDelivery): Promise<void> {
  const o = parse(delivery);
  if (o === null) return;
  await lockPeriod(ctx); // the period first, then this order's turn, then the channel row (ADR-006 §1)
  await holdTurn(ctx, orderTurn(o.externalId));
  const tx = salesTx(ctx);
  const [fresh] = await tx.insert(channelOrders).values({ channel: CHANNEL, externalId: o.externalId, label: o.label, customerName: o.name,
    shopTotal: sum(o.lines.map((l) => dec(l.price).times(String(l.qty)).minus(l.discount))).toFixed(2), status: 'held', sourceUpdatedAt: o.updatedAt,
    deliveryId: delivery.id }).onConflictDoNothing().returning({ id: channelOrders.id });
  if (fresh === undefined) {
    // Whichever event came first made the row: a cancel before this create, or this order again. Nothing more to make.
    const [row] = await tx.select({ id: channelOrders.id }).from(channelOrders)
      .where(and(eq(channelOrders.channel, CHANNEL), eq(channelOrders.externalId, o.externalId))).for('update');
    if (row !== undefined) await noteEvent(ctx, row.id, 'orders/create', delivery, o.updatedAt, 'stale');
    return;
  }
  const result = await takeOrder(ctx, o, false);
  await settle(ctx, fresh.id, result);
  if ('orderId' in result) await receiveOnlinePayments(ctx, o.externalId);
  await noteEvent(ctx, fresh.id, 'orders/create', delivery, o.updatedAt, 'orderId' in result ? 'applied' : 'held');
}

export const settle = (ctx: Ctx, id: string, r: { orderId: string } | { reasons: Reason[] }) => salesTx(ctx).update(channelOrders)
  .set('orderId' in r ? { status: 'taken', orderId: r.orderId, holdReasons: [] } : { status: 'held', holdReasons: r.reasons }).where(eq(channelOrders.id, id));

export function parse(delivery: WebhookDelivery): ShopifyOrder | null {
  try {
    return parseShopifyOrder(delivery.payload);
  } catch {
    return null;
  }
}

/** The cancel job (a Shopify orders/cancelled): before its create, the order is never made; after, a confirmed order with
 * nothing delivered is cancelled; goods that have gone hold it for a person (ADR-013 §3). */
export async function takeShopifyCancel(ctx: Ctx, delivery: WebhookDelivery): Promise<void> {
  const o = parse(delivery);
  if (o === null) return;
  await lockPeriod(ctx); // the period first, then this order's turn, then the channel row (ADR-006 §1)
  await holdTurn(ctx, orderTurn(o.externalId));
  const tx = salesTx(ctx);
  const [fresh] = await tx.insert(channelOrders).values({ channel: CHANNEL, externalId: o.externalId, label: o.label, customerName: o.name,
    status: 'cancelled', sourceUpdatedAt: o.updatedAt, deliveryId: delivery.id }).onConflictDoNothing().returning({ id: channelOrders.id });
  if (fresh !== undefined) return noteEvent(ctx, fresh.id, 'orders/cancelled', delivery, o.updatedAt, 'applied');
  const [row] = await tx.select({ id: channelOrders.id, status: channelOrders.status, orderId: channelOrders.orderId, at: channelOrders.sourceUpdatedAt })
    .from(channelOrders).where(and(eq(channelOrders.channel, CHANNEL), eq(channelOrders.externalId, o.externalId))).for('update');
  if (row === undefined) return;
  if (o.updatedAt <= row.at || row.status === 'cancelled' || row.status === 'rejected') return noteEvent(ctx, row.id, 'orders/cancelled', delivery, o.updatedAt, 'stale');
  const set = (change: Partial<typeof channelOrders.$inferInsert>) => tx.update(channelOrders).set({ sourceUpdatedAt: o.updatedAt, ...change }).where(eq(channelOrders.id, row.id));
  if (row.orderId === null) {
    await set({ status: 'cancelled', holdReasons: [] });
    return noteEvent(ctx, row.id, 'orders/cancelled', delivery, o.updatedAt, 'applied');
  }
  if ((await orderDelivered(ctx, row.orderId)).any) {
    await set({ status: 'held', holdReasons: [{ code: 'cancel_after_delivery', message: 'Shopify cancelled an order whose goods have gone: close it short or credit it by hand' }] });
    return noteEvent(ctx, row.id, 'orders/cancelled', delivery, o.updatedAt, 'held');
  }
  await cancelOrderNow(ctx, { id: row.orderId, reason: 'Cancelled in the online store' });
  await set({ status: 'cancelled' });
  return noteEvent(ctx, row.id, 'orders/cancelled', delivery, o.updatedAt, 'applied');
}

const reasonsOf = (v: unknown): Reason[] => z.array(z.object({ code: z.string(), message: z.string() })).catch([]).parse(v);

/** GET /sales/online-orders (online_orders:review). */
export async function listOnlineOrdersNow(ctx: Ctx, { status }: In<typeof listOnlineOrders>): Promise<Out<typeof listOnlineOrders>> {
  const rows = await salesTx(ctx).select({ id: channelOrders.id, label: channelOrders.label, customerName: channelOrders.customerName,
    shopTotal: channelOrders.shopTotal, status: channelOrders.status, orderId: channelOrders.orderId, holdReasons: channelOrders.holdReasons,
    decisionReason: channelOrders.decisionReason, receivedAt: channelOrders.createdAt }).from(channelOrders)
    .where(eq(channelOrders.status, status ?? 'held')).orderBy(desc(channelOrders.createdAt), desc(channelOrders.id)).limit(200);
  const items = rows.map(({ holdReasons, status: s, ...r }) => ({ ...r, refundId: null, payoutId: null, receivedAt: isoMoment(r.receivedAt), status: z.enum(['held', 'taken', 'rejected', 'cancelled']).parse(s), reasons: reasonsOf(holdReasons) }));
  if ((status ?? 'held') !== 'held') return { items };
  // A refund held for a person (RAD-201) shows here as its own entry whatever its order's status, a cancelled one included, until it is closed.
  const refunds = await salesTx(ctx).select({ refundId: channelOrderRefunds.id, externalId: channelOrderRefunds.externalId, amount: channelOrderRefunds.amount, holdReasons: channelOrderRefunds.holdReasons,
    receivedAt: channelOrderRefunds.createdAt, label: channelOrders.label, customerName: channelOrders.customerName, shopTotal: channelOrders.shopTotal,
    status: channelOrders.status, orderId: channelOrders.orderId, decisionReason: channelOrders.decisionReason })
    .from(channelOrderRefunds).leftJoin(channelOrders, and(eq(channelOrders.channel, channelOrderRefunds.channel), eq(channelOrders.externalId, channelOrderRefunds.orderExternalId)))
    .where(eq(channelOrderRefunds.status, 'held')).orderBy(desc(channelOrderRefunds.createdAt)).limit(200);
  const extra = refunds.map((r) => ({ id: r.refundId, refundId: r.refundId, payoutId: null, label: r.label ?? `Refund ${r.externalId}`, customerName: r.customerName, shopTotal: r.amount, // a refund's row shows what was refunded, not its order's total
    status: z.enum(['held', 'taken', 'rejected', 'cancelled']).parse(r.status ?? 'held'), orderId: r.orderId, decisionReason: r.decisionReason, receivedAt: isoMoment(r.receivedAt),
    reasons: [{ code: 'refund_held', message: `Refund ${r.externalId}: ${reasonsOf(r.holdReasons).map((x) => x.message).join('; ')}` }] }));
  // A payout held for a person shows as an entry of its own too, until it is closed: nothing taken is dropped (ADR-013 §5).
  const payouts = await salesTx(ctx).select({ id: channelPayouts.id, externalId: channelPayouts.externalId, net: channelPayouts.net, holdReasons: channelPayouts.holdReasons,
    channel: channelPayouts.channel, receivedAt: channelPayouts.createdAt }).from(channelPayouts).where(eq(channelPayouts.status, 'held')).orderBy(desc(channelPayouts.createdAt)).limit(200);
  const heldPayouts = payouts.map((p) => ({ id: p.id, refundId: null, payoutId: p.id, label: `${p.channel === 'card' ? 'Card payout' : 'Payout'} ${p.externalId}`, customerName: null, shopTotal: p.net,
    status: 'held' as const, orderId: null, decisionReason: null, receivedAt: isoMoment(p.receivedAt),
    reasons: [{ code: 'payout_held', message: `Payout ${p.externalId}: ${reasonsOf(p.holdReasons).map((x) => x.message).join('; ')}` }] }));
  return { items: [...items, ...extra, ...heldPayouts].sort((x, y) => (x.receivedAt < y.receivedAt ? 1 : -1)).slice(0, 200) };
}

async function heldRow(ctx: Ctx, id: string) {
  const [row] = await salesTx(ctx).select({ id: channelOrders.id, status: channelOrders.status, orderId: channelOrders.orderId,
    deliveryId: channelOrders.deliveryId, externalId: channelOrders.externalId }).from(channelOrders).where(eq(channelOrders.id, id)).for('update');
  if (row === undefined) throw new AppError('not_found', 'There is no such online order');
  if (row.status !== 'held') throw wrongStatus('online order', row.status, 'decided again');
  return row;
}

/** POST /sales/online-orders/:id/release (online_orders:review): the held order, taken as it is through the order's own checks. */
export async function releaseOnlineOrderNow(reviewer: Ctx, { id }: In<typeof releaseOnlineOrder>): Promise<Out<typeof releaseOnlineOrder>> {
  const ctx = asShop(reviewer);
  await lockPeriod(ctx); // the period first, then the order's turn, then the channel row (ADR-006 §1)
  const [named] = await salesTx(ctx).select({ externalId: channelOrders.externalId }).from(channelOrders).where(eq(channelOrders.id, id));
  if (named !== undefined) await holdTurn(ctx, orderTurn(named.externalId));
  const row = await heldRow(ctx, id);
  if (row.orderId !== null) throw new AppError('cannot_release', 'This order already exists, and the hold is on a change or cancel Shopify sent for it: apply that by hand, then reject this hold');
  const delivery = row.deliveryId === null ? null : await webhookDeliveryById(ctx, row.deliveryId);
  const o = delivery === null ? null : parse(delivery);
  if (o === null) throw new AppError('cannot_release', 'The stored order can’t be read again');
  const result = await takeOrder(ctx, o, true);
  if (!('orderId' in result)) {
    throw new AppError('cannot_release', result.reasons.map((r) => r.message).join('; '), result.reasons.map((r) => ({ path: [], code: r.code, message: r.message })));
  }
  await settle(ctx, id, result);
  await receiveOnlinePayments(ctx, row.externalId);
  return { orderId: result.orderId };
}

/** POST /sales/online-orders/:id/reject (online_orders:review): the held order set aside, with the person's reason. */
export async function rejectOnlineOrderNow(ctx: Ctx, { id, reason }: In<typeof rejectOnlineOrder>): Promise<Out<typeof rejectOnlineOrder>> {
  const row = await heldRow(ctx, id);
  // A hold on an order already made (a cancel after delivery) is set aside: the order stays as it is.
  await salesTx(ctx).update(channelOrders).set({ status: row.orderId === null ? 'rejected' : 'taken', decisionReason: reason, holdReasons: [] })
    .where(eq(channelOrders.id, id));
  return {};
}

/** POST /sales/online-orders/refunds/:id/close (online_orders:review): a held refund the person dealt with by hand, closed. */
export async function closeOnlineOrderRefundNow(ctx: Ctx, { id, reason }: In<typeof closeOnlineOrderRefund>): Promise<Out<typeof closeOnlineOrderRefund>> {
  const [r] = await salesTx(ctx).select({ status: channelOrderRefunds.status }).from(channelOrderRefunds).where(eq(channelOrderRefunds.id, id)).for('update');
  if (r === undefined) throw new AppError('not_found', 'There is no such refund');
  if (r.status !== 'held') throw wrongStatus('refund', r.status, 'closed');
  await salesTx(ctx).update(channelOrderRefunds).set({ status: 'closed', decisionReason: reason }).where(eq(channelOrderRefunds.id, id));
  return {};
}

/** POST /sales/online-orders/payouts/:id/close (online_orders:review): a held payout the person booked by hand, closed. */
export async function closeOnlinePayoutNow(ctx: Ctx, { id, reason }: In<typeof closeOnlinePayout>): Promise<Out<typeof closeOnlinePayout>> {
  const [p] = await salesTx(ctx).select({ status: channelPayouts.status }).from(channelPayouts).where(eq(channelPayouts.id, id)).for('update');
  if (p === undefined) throw new AppError('not_found', 'There is no such payout');
  if (p.status !== 'held') throw wrongStatus('payout', p.status, 'closed');
  await salesTx(ctx).update(channelPayouts).set({ status: 'closed', decisionReason: reason }).where(eq(channelPayouts.id, id));
  return {};
}

/** The transaction job (a Shopify order_transactions/create): stored once by its id, then received if its order is taken. Only a
 * rupee payment above nothing counts. The receipt is dated the day it was taken in the store (never after today), so a retry
 * a day later doesn't date it late. */
export async function takeShopifyTransaction(ctx: Ctx, delivery: WebhookDelivery): Promise<void> {
  let t;
  try {
    t = parseShopifyTransaction(delivery.payload);
  } catch {
    return;
  }
  if (!t.paid || t.test || t.currency !== 'INR' || !dec(t.amount).gt(0)) return;
  await lockPeriod(ctx); // the period first, then this order's turn, which the order job takes too (ADR-006 §1)
  await holdTurn(ctx, orderTurn(t.orderExternalId));
  const on = t.takenAt === null ? today() : indiaDate(t.takenAt);
  await salesTx(ctx).insert(channelOrderPayments).values({ channel: CHANNEL, orderExternalId: t.orderExternalId, externalId: t.externalId,
    amount: roundMoney(t.amount), paidOn: on > today() ? today() : on }).onConflictDoNothing();
  await receiveOnlinePayments(ctx, t.orderExternalId);
}
