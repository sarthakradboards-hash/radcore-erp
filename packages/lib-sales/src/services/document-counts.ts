// Quotes', orders' and delivery returns' count cards (RAD-125, ADR-001 §6's lists: a list has no total, RC-176, so a screen that shows
// counts asks for them here). Each status's count, within the principal's scope exactly as its list is (E7), every
// status present, 0 where none.
import { vDeliveryLeft } from '@radcore/db/views';
import { deliveries, deliveryReturns, invoices, salesOrders, salesQuotes, salesTx } from '@radcore/db/sales';
import { type In, type Out, SALES_ORDER_STATUSES, SALES_QUOTE_STATUSES } from '@radcore/lib-common';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, count, eq, gt, inArray, type AnyColumn, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { countDeliveryReturns, countOrders, countQuotes, countSalesDrafts } from '../contract.ts';

/** Whether a delivery of the caller's query has something left to invoice (v_delivery_left): a condition on the caller's
 * own rows, so the to-invoice list and its count can't disagree, and a page is never short of deliveries still waiting. */
export const stillToInvoice = (ctx: Ctx): SQL => inArray(deliveries.id,
  salesTx(ctx).select({ id: vDeliveryLeft.deliveryId }).from(vDeliveryLeft).where(gt(vDeliveryLeft.left, '0')));

/** Each status's count of the table's rows (`where`), within the principal's scope as its list is (`owner`), every status
 * present, 0 where none. */
async function countBy<S extends string>(ctx: Ctx, statuses: readonly S[], t: { table: PgTable; status: PgColumn; owner: AnyColumn },
  where: SQL | undefined): Promise<{ byStatus: Record<S, number> }> {
  const rows = await salesTx(ctx).select({ status: t.status, n: count() }).from(t.table)
    .where(and(where, listScope(ctx, 'sales:read', t.owner))).groupBy(t.status);
  return { byStatus: Object.fromEntries(statuses.map((s) => [s, rows.find((r) => r.status === s)?.n ?? 0])) as Record<S, number> };
}

/** GET /sales/quote-counts (sales:read). */
export const quoteCounts = (ctx: Ctx, { partyId }: In<typeof countQuotes>): Promise<Out<typeof countQuotes>> =>
  countBy(ctx, SALES_QUOTE_STATUSES, { table: salesQuotes, status: salesQuotes.status, owner: salesQuotes.createdBy },
    partyId === undefined ? undefined : eq(salesQuotes.partyId, partyId));

/** GET /sales/order-counts (sales:read). */
export const orderCounts = (ctx: Ctx, { partyId }: In<typeof countOrders>): Promise<Out<typeof countOrders>> =>
  countBy(ctx, SALES_ORDER_STATUSES, { table: salesOrders, status: salesOrders.status, owner: salesOrders.createdBy },
    partyId === undefined ? undefined : eq(salesOrders.partyId, partyId));

/** GET /sales/draft-counts (sales:read): the draft invoices and deliveries, as /sales/invoices and /sales/deliveries list
 * them (RAD-194), and the posted deliveries still to invoice, as the to-invoice list has them. */
export async function salesDraftCounts(ctx: Ctx): Promise<Out<typeof countSalesDrafts>> {
  const [i, d, [waiting]] = await Promise.all([
    countBy(ctx, ['draft'], { table: invoices, status: invoices.status, owner: invoices.owner }, undefined),
    countBy(ctx, ['draft'], { table: deliveries, status: deliveries.status, owner: deliveries.owner }, undefined),
    // shortcut: reads every posted delivery, return and invoice line, on Home's load too; count it for the Sales dashboard
    // alone, or keep what's left on the delivery, when that read shows in timings.
    salesTx(ctx).select({ n: count() }).from(deliveries)
      .where(and(eq(deliveries.status, 'posted'), stillToInvoice(ctx), listScope(ctx, 'sales:read', deliveries.owner)))]);
  return { invoices: i.byStatus.draft, deliveries: d.byStatus.draft, toInvoice: waiting?.n ?? 0 };
}

/** GET /sales/delivery-return-counts (sales:read): a delivery's, with `deliveryId` (auditor-3 on #288). */
export const deliveryReturnCounts = (ctx: Ctx, { deliveryId }: In<typeof countDeliveryReturns>): Promise<Out<typeof countDeliveryReturns>> =>
  countBy(ctx, ['draft', 'posted', 'cancelled'] as const, { table: deliveryReturns, status: deliveryReturns.status, owner: deliveryReturns.owner },
    deliveryId === undefined ? undefined : eq(deliveryReturns.deliveryId, deliveryId));
