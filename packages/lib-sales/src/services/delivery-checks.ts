// A delivery's figures and its checks (M3-08, RAD-112; ADR-007 §9, M3-07's checkSale at 'deliver'). Each line sells at
// its order line's rate after discount, with GST at the rate in force on the delivery's date: what Goods Delivered Not
// Invoiced and the party's credit carry until it's invoiced. Its lines copy their order lines' prices unchanged, so
// only credit is checked here (§9: price where it isn't copied from an approved order line). Over it, posting needs
// an override someone else approved (sales:override), for exactly these figures and issues, as an order's.
import { deliveries, deliveryLines, salesOrderLines, salesOrders, salesTx } from '@radcore/db/sales';
import { dec, type Money } from '@radcore/lib-common';
import { gstRateFor, namingItem } from '@radcore/lib-gst';
import type { Ctx } from '@radcore/lib-platform';
import { dearestCost, itemLabels } from '@radcore/lib-stock';
import { asc, eq, inArray } from 'drizzle-orm';
import { checkSale, coveredBy, overridden, overrideApproval, type ApprovedThrough, type SaleCheck } from './checks.ts';
import { deliveredNotInvoiced, picksOf } from './delivered.ts';
import { lineValues, netRate } from './document-rules.ts';
import { toRupee } from './invoice-rules.ts';
import { approvalOf, sayOutgrown } from './order-checks.ts';

type Delivery = { orderId: string; partyId: string; locationId: string; businessDate: string; createdBy: string };
type Line = { id: string; orderLineId: string; itemId: string; qty: string };
type Picked = Line & { picks: unknown };

/** A delivery's lines, in their order. */
export const deliveryLinesOf = (ctx: Ctx, deliveryId: string) => salesTx(ctx).select({ id: deliveryLines.id, lineNo: deliveryLines.lineNo,
  orderLineId: deliveryLines.orderLineId, itemId: deliveryLines.itemId, qty: deliveryLines.qty, picks: deliveryLines.picks })
  .from(deliveryLines).where(eq(deliveryLines.deliveryId, deliveryId)).orderBy(asc(deliveryLines.lineNo));

/** What each line sells for: its taxable value and GST, at its order line's rate and discount, on the delivery's date. */
export async function pricedLines(ctx: Ctx, on: string, lines: readonly Line[]): Promise<{ taxable: Money; gst: Money }[]> {
  if (lines.length === 0) return [];
  const rates = new Map((await salesTx(ctx).select({ id: salesOrderLines.id, rate: salesOrderLines.rate, discountPercent: salesOrderLines.discountPercent })
    .from(salesOrderLines).where(inArray(salesOrderLines.id, lines.map((l) => l.orderLineId)))).map((r) => [r.id, r]));
  const hsn = await itemLabels(ctx, lines.map((l) => l.itemId));
  const priced: { taxable: Money; gst: Money }[] = [];
  for (const l of lines) {
    const gstPercent = (await gstRateFor(ctx, hsn.get(l.itemId)?.hsn ?? '', on).catch(namingItem(hsn.get(l.itemId)?.name))).rate;
    const r = rates.get(l.orderLineId);
    priced.push(lineValues({ qty: l.qty, rate: r?.rate ?? '0', discountPercent: r?.discountPercent ?? '0', gstPercent }));
  }
  return priced;
}

/** What an override approves of the delivery: its order, party, place, date and lines, as plain JSON (RAD-38). */
// With the units named, so an approval for one doesn't pass a dearer one (D-105).
const figuresOf = (d: Delivery, lines: readonly Picked[]) => ({ orderId: d.orderId, partyId: d.partyId, locationId: d.locationId,
  businessDate: d.businessDate, lines: lines.map((l) => {
    const { serials } = picksOf(l.picks);
    return { orderLineId: l.orderLineId, itemId: l.itemId, qty: l.qty, ...(serials.length === 0 ? {} : { serials }) };
  }) });

/** What the delivery asks checkSale: what it adds at selling value with GST, to the rupee as its invoice will be and as
 * the order's total is (the architect on RAD-115), beside what the party already has delivered and not invoiced; its
 * lines unpriced, as their prices are the order's, except one naming units with a cost of their own: the order was judged
 * before they were chosen, so its price is judged against theirs here (D-105). Only below cost can come of that. */
async function saleOf(ctx: Ctx, d: Delivery, lines: readonly Picked[]): Promise<SaleCheck> {
  const priced = await pricedLines(ctx, d.businessDate, lines);
  const sold = new Map((await salesTx(ctx).select({ id: salesOrderLines.id, rate: salesOrderLines.rate,
    discountPercent: salesOrderLines.discountPercent, warranty: salesOrderLines.warranty }).from(salesOrderLines)
    .where(inArray(salesOrderLines.id, lines.map((l) => l.orderLineId)))).map((r) => [r.id, r]));
  const judged = await Promise.all(lines.map(async (l) => {
    const { serials } = picksOf(l.picks);
    const o = sold.get(l.orderLineId);
    const rate = o === undefined || o.warranty || await dearestCost(ctx, l.itemId, serials) === null ? null : netRate(o.rate, o.discountPercent);
    // Its list rate as its own rate: the discount and a missing list price were judged on the order.
    return { itemId: l.itemId, locationId: d.locationId, rate, listRate: rate, serials };
  }));
  return {
    stage: 'deliver', partyId: d.partyId, on: d.businessDate, pricedBy: d.createdBy,
    adds: toRupee(priced.reduce((s, p) => s.plus(dec(p.taxable)).plus(dec(p.gst)), dec('0'))),
    notInvoiced: await deliveredNotInvoiced(ctx, d.partyId),
    lines: judged,
  };
}

/** The override's spec, for defineApproval with approvalContracts('sales-delivery-override', 'sales:override'). */
export const deliveryOverride = overrideApproval({
  kind: 'sales-delivery-override',
  table: 'deliveries',
  parts: ['delivery_lines'],
  async read(ctx, id, { forUpdate }) {
    const q = salesTx(ctx).select({ orderId: deliveries.orderId, partyId: deliveries.partyId, locationId: deliveries.locationId,
      businessDate: deliveries.businessDate, status: deliveries.status, owner: deliveries.owner, createdBy: deliveries.createdBy }).from(deliveries)
      .where(eq(deliveries.id, id));
    const [d] = forUpdate ? await q.for('update') : await q;
    // Its maker asks (deliveries:write) and someone else decides (sales:override); outside both, there's no such delivery.
    if (d === undefined || d.status !== 'draft') return null;
    if (!ctx.can('deliveries:write', { owner: d.owner }) && !ctx.can('sales:override', { owner: d.owner })) return null;
    const lines = await deliveryLinesOf(ctx, id);
    const sale = await saleOf(ctx, d, lines);
    return { figures: figuresOf(d, lines), sale, total: sale.adds };
  },
  async refs(ctx, ids) {
    const rows = await salesTx(ctx).select({ id: deliveries.id, number: salesOrders.number, owner: deliveries.owner }).from(deliveries)
      .innerJoin(salesOrders, eq(salesOrders.id, deliveries.orderId)).where(inArray(deliveries.id, [...ids]));
    return new Map(rows.filter((r) => ctx.can('sales:read', { owner: r.owner })).map((r) => [r.id, r.number]));
  },
  // It records what was approved; posting the delivery is its maker's next step.
});

/** Whether the delivery takes every line of its order at its full quantity, and nothing else: a held quick bill's own. */
async function wholeOrder(ctx: Ctx, d: Delivery, lines: readonly Line[]): Promise<boolean> {
  const ordered = await salesTx(ctx).select({ id: salesOrderLines.id, qty: salesOrderLines.qty }).from(salesOrderLines)
    .where(eq(salesOrderLines.orderId, d.orderId));
  return ordered.length === lines.length && ordered.every((o) => lines.some((l) => l.orderLineId === o.id && dec(l.qty).eq(dec(o.qty))));
}

/**
 * Runs the delivery's credit check as it posts. With issues it's refused, `needs_override`, naming each, unless an
 * override was approved for exactly this delivery and these issues; or, completing a held quick bill (`through`, never
 * from a route), its order's approval covers them and this is that order's whole delivery (the architect on RAD-115).
 * A plain delivery, whole or part, goes through on its order's approval too (RAD-234), and records it on its row.
 */
export async function checkDelivery(ctx: Ctx, d: Delivery & { id: string; overrideVersion: string | null; overrideAfter: string | null }, lines: readonly Picked[],
  through?: ApprovedThrough): Promise<void> {
  const result = await checkSale(ctx, await saleOf(ctx, d, lines));
  if (result.issues.length === 0) return;
  if (through !== undefined && through.orderId === d.orderId && coveredBy(through, result) && await wholeOrder(ctx, d, lines)) return;
  const approval = through === undefined ? await approvalOf(ctx, d.orderId) : null;
  if (approval !== null && coveredBy(approval, result)) {
    await salesTx(ctx).update(deliveries).set({ overrideVersion: approval.version, overrideAfter: String(approval.after) }).where(eq(deliveries.id, d.id));
    return;
  }
  sayOutgrown(approval, result, () => overridden(ctx, d, figuresOf(d, lines), result, 'delivery', 'posted'));
}
