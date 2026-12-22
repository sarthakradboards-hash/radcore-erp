// The quick bills held for an approval (RAD-115, RC-190's hold and recall; the architect's ruling): a list a cashier
// comes back to, or another at the till picks up. At the order's scope, as completing one is, so it never offers a bill
// the reader can't finish. A rejected or abandoned hold is thrown away by deleting its draft order (DELETE
// /sales/orders/:id), which takes its hold with it.
import { after, deliveries, quickBillHolds, salesOrderLines, salesOrders, salesTx } from '@radcore/db/sales';
import { type In, type Out, roundMoney } from '@radcore/lib-common';
import { awaitingApproval, type Ctx, cursorOf, isoMoment, listScope, MOMENT_PAGE_KEY, pageRows, principalsOf } from '@radcore/lib-platform';
import { and, asc, count, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import type { listHeldQuickBills } from '../contract.ts';
import { orderOverride } from './order-checks.ts';
import { partyNames } from './party-names.ts';
import type { PlannedPayment } from './quick-bill-holds.ts';

/** GET /sales/quick-bills/held (invoices:write): oldest first, a page at a time, the reader's own at `own` scope. */
export async function heldBillsPage(ctx: Ctx, input: In<typeof listHeldQuickBills>): Promise<Out<typeof listHeldQuickBills>> {
  const key = cursorOf(MOMENT_PAGE_KEY, input.after);
  const rows = await salesTx(ctx).select({ orderId: quickBillHolds.orderId, payments: quickBillHolds.payments, at: quickBillHolds.createdAt,
    by: quickBillHolds.createdBy, partyId: salesOrders.partyId, approved: salesOrders.overrideVersion })
    .from(quickBillHolds).innerJoin(salesOrders, eq(salesOrders.id, quickBillHolds.orderId)).where(and(
      listScope(ctx, 'invoices:write', salesOrders.createdBy), or(isNull(salesOrders.source), ne(salesOrders.source, 'job')),
      after([quickBillHolds.createdAt, quickBillHolds.orderId], key && [key.at, key.id], 'asc'),
    )).orderBy(asc(quickBillHolds.createdAt), asc(quickBillHolds.orderId)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ at: r.at, id: r.orderId }));
  const ids = page.map((r) => r.orderId);
  const counts = new Map(ids.length === 0 ? [] : (await salesTx(ctx).select({ id: salesOrderLines.orderId, n: count() }).from(salesOrderLines)
    .where(inArray(salesOrderLines.orderId, ids)).groupBy(salesOrderLines.orderId)).map((c) => [c.id, c.n]));
  const waiting = await awaitingApproval(ctx, orderOverride, ids);
  const names = await partyNames(ctx, page.map((r) => r.partyId));
  const who = await principalsOf(ctx, page.map((r) => r.by));
  return {
    items: page.map((r) => ({ orderId: r.orderId, partyId: r.partyId, partyName: names.get(r.partyId) ?? '', items: counts.get(r.orderId) ?? 0,
      // Each planned payment's method and amount, never its reference (no card or bank detail on a list).
      payments: (r.payments as PlannedPayment[]).map((p) => ({ method: p.method, amount: roundMoney(p.amount) })),
      // A held bill always asked: waiting while its request is, approved once its order carries the approval, else
      // turned down (rejected, or gone stale and not asked again).
      approval: waiting.has(r.orderId) ? 'waiting' as const : r.approved !== null ? 'approved' as const : 'rejected' as const,
      heldBy: who(r.by), heldAt: isoMoment(r.at) })),
    next,
  };
}

/**
 * A job's held bill, judged by the hold itself (ADR-011 §6), called by lib-service: null when the order has no hold; else where its approval
 * stands (waiting, approved or turned down, as the list reads it), whether the reader may complete or drop it (at the order's scope), and if so
 * its planned payments (method and amount).
 */
export async function jobBillHold(ctx: Ctx, orderId: string): Promise<{ state: 'waiting' | 'approved' | 'rejected'; actable: boolean; payments: { method: PlannedPayment['method']; amount: string }[] } | null> {
  const [row] = await salesTx(ctx).select({ approved: salesOrders.overrideVersion, createdBy: salesOrders.createdBy, payments: quickBillHolds.payments }).from(quickBillHolds)
    .innerJoin(salesOrders, eq(salesOrders.id, quickBillHolds.orderId)).where(eq(quickBillHolds.orderId, orderId));
  if (row === undefined) return null;
  const waiting = (await awaitingApproval(ctx, orderOverride, [orderId])).has(orderId);
  const actable = ctx.can('invoices:write', { owner: row.createdBy });
  // The planned payments, method and amount only (never a reference), for the one who may complete the bill: it asks a card's code again.
  return { state: waiting ? 'waiting' : row.approved !== null ? 'approved' : 'rejected', actable,
    payments: actable ? (row.payments as PlannedPayment[]).map((p) => ({ method: p.method, amount: roundMoney(p.amount) })) : [] };
}

/** The order a delivery was made for (a job's drop puts its earlier bill's order back), or null. */
export async function orderOfDelivery(ctx: Ctx, deliveryId: string): Promise<string | null> {
  const [row] = await salesTx(ctx).select({ orderId: deliveries.orderId, createdBy: deliveries.createdBy }).from(deliveries).where(eq(deliveries.id, deliveryId));
  if (row !== undefined) ctx.see('deliveries:write', { owner: row.createdBy });
  return row?.orderId ?? null;
}
