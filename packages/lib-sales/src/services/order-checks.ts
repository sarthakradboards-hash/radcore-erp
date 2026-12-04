// An order's credit and price checks (M3-07's checkSale, at 'confirm'; RC-061, RC-131) and their override (RAD-112).
// Confirming an order with an issue (over its party's limit, a bill overdue, a line below cost or over its discount)
// needs someone else to approve an override first (sales:override, through defineApproval, RAD-38). The approval
// records the version it approved on the order; confirming takes it while the order and its issues still hash to it,
// so a changed line, a payment or a new cost in between makes it stale.
import { priceListVersions, salesOrderLines, salesOrders, salesTx } from '@radcore/db/sales';
import type { Ctx } from '@radcore/lib-platform';
import { asc, eq } from 'drizzle-orm';
import { checkSale, overridden, overrideApproval, type SaleCheck } from './checks.ts';
import { deliveredNotInvoiced } from './delivered.ts';
import { amountsOf, type Amounts } from './document-amounts.ts';
import { listRateBeforeTax, netRate } from './document-rules.ts';
import { heldPaid } from './quick-bill-holds.ts';

type Order = { partyId: string; businessDate: string; createdBy: string };
type Line = { itemId: string; qty: string; rate: string; discountPercent: string; listRate: string | null; listTaxInclusive: boolean | null };

// Each line with its list rate as priced and whether its version includes GST.
const linesOf = (ctx: Ctx, orderId: string) => salesTx(ctx).select({ itemId: salesOrderLines.itemId, qty: salesOrderLines.qty,
  rate: salesOrderLines.rate, discountPercent: salesOrderLines.discountPercent, listRate: salesOrderLines.listRate,
  listTaxInclusive: priceListVersions.taxInclusive }).from(salesOrderLines)
  .leftJoin(priceListVersions, eq(priceListVersions.id, salesOrderLines.listVersionId))
  .where(eq(salesOrderLines.orderId, orderId)).orderBy(asc(salesOrderLines.lineNo));

// Where an order's goods go when it has its own address (an online order, RC-139), which decides its place of supply.
const shipStateOf = async (ctx: Ctx, orderId: string) => (await salesTx(ctx).select({ s: salesOrders.shipToStateCode }).from(salesOrders)
  .where(eq(salesOrders.id, orderId)))[0]?.s ?? undefined;
// What an online order was paid in the store: its credit check takes it as paid now, as a held quick bill's planned payments are.
const paidOnlineOf = async (ctx: Ctx, orderId: string) => (await salesTx(ctx).select({ p: salesOrders.paidOnline }).from(salesOrders)
  .where(eq(salesOrders.id, orderId)))[0]?.p ?? undefined;

/** What an override approves of the order: its party, date and lines, as plain JSON (RAD-38). */
const figuresOf = (o: Omit<Order, 'createdBy'>, lines: readonly Line[]) =>
  ({ partyId: o.partyId, businessDate: o.businessDate, lines: lines.map((l) => ({ ...l })) });

/** What the order asks checkSale at confirmation: its total as worked out to be stored (the architect on RAD-112), each
 * line at its rate after discount against its stored list rate before GST at the line's rate (the architect on RAD-113),
 * from the sellable places together, since an order names no place, judged by its maker's discount limit (RAD-112). */
async function saleOf(ctx: Ctx, o: Order, lines: readonly Line[], a: Amounts, paidNow?: string): Promise<SaleCheck> {
  return {
    stage: 'confirm', partyId: o.partyId, on: o.businessDate, pricedBy: o.createdBy, adds: a.totals.total,
    ...(paidNow === undefined ? {} : { paidNow }),
    notInvoiced: await deliveredNotInvoiced(ctx, o.partyId),
    lines: lines.map((l, i) => ({ itemId: l.itemId, locationId: null, rate: netRate(l.rate, l.discountPercent),
      listRate: l.listRate === null ? null : listRateBeforeTax(l.listRate, l.listTaxInclusive === true, a.lines[i]?.gstRate ?? '0') })),
  };
}

/** The order as its override judges it: its figures, and what it asks checkSale (a held quick bill's with its planned
 * payments taken). Its maker asks (sales:write) and someone else decides (sales:override); outside both, null. */
async function readOrder(ctx: Ctx, id: string, { forUpdate }: { forUpdate: boolean }) {
  const q = salesTx(ctx).select({ partyId: salesOrders.partyId, businessDate: salesOrders.businessDate, status: salesOrders.status,
    createdBy: salesOrders.createdBy })
    .from(salesOrders).where(eq(salesOrders.id, id));
  const [order] = forUpdate ? await q.for('update') : await q;
  // Its maker asks (sales:write) and someone else decides (sales:override); outside both, there's no such order.
  if (order === undefined || order.status !== 'draft') return null;
  if (!ctx.can('sales:write', { owner: order.createdBy }) && !ctx.can('sales:override', { owner: order.createdBy })) return null;
  const lines = await linesOf(ctx, id);
  // A held quick bill is judged with its planned payments taken, as completing it takes them first (RAD-115).
  const paid = await heldPaid(ctx, id) ?? await paidOnlineOf(ctx, id) ?? null;
  return { figures: figuresOf(order, lines), sale: await saleOf(ctx, order, lines, await amountsOf(ctx, order.partyId, order.businessDate, lines, await shipStateOf(ctx, id)),
    paid ?? undefined) };
}

export const orderOverride = overrideApproval({
  kind: 'sales-order-override',
  table: 'sales_orders',
  parts: ['sales_order_lines'],
  read: readOrder,
  // It records what was approved; confirming the order is its maker's next step. A held quick bill's figure is with its
  // planned payments taken, as readOrder judges it (the architect on RAD-135).
});

/** What a held quick bill's party would owe, its planned payments taken: what its approval holds for. Null when the
 * order isn't held. Reads only. */
export async function heldExposure(ctx: Ctx, orderId: string): Promise<string | null> {
  if (await heldPaid(ctx, orderId) === null) return null;
  const doc = await readOrder(ctx, orderId, { forUpdate: false });
  return doc === null ? null : (await checkSale(ctx, doc.sale)).credit.after;
}

/** The order's check now, as confirming it will run it: what completing a held quick bill lets its delivery and invoice
 * through on (the issue kinds, and what's owed then). Reads only. */
export async function orderCheckNow(ctx: Ctx, orderId: string, o: Order) {
  const lines = await linesOf(ctx, orderId);
  return checkSale(ctx, await saleOf(ctx, o, lines, await amountsOf(ctx, o.partyId, o.businessDate, lines, await shipStateOf(ctx, orderId)), await paidOnlineOf(ctx, orderId)));
}

/** For a quick bill's preview (RAD-115, the architect): the issue codes confirming these lines would raise, as the
 * save would judge them with its receipts taken first (`paidNow`, as a hold's are). Reads only, and answers codes only,
 * never a cost or a balance. */
export async function orderIssues(ctx: Ctx, o: Order, lines: readonly Line[], paid: string): Promise<string[]> {
  const sale = await saleOf(ctx, o, lines, await amountsOf(ctx, o.partyId, o.businessDate, lines), paid);
  return (await checkSale(ctx, sale)).issues.map((i) => i.code);
}

/**
 * Runs the order's checks at confirmation, on the amounts it's about to store. With issues it's refused,
 * `needs_override`, naming each, unless an override was approved for exactly this order and these issues. Answers the
 * amounts, for the caller to store.
 */
export async function checkOrder(ctx: Ctx, orderId: string, o: Order & { overrideVersion: string | null; overrideAfter: string | null }): Promise<Amounts> {
  const lines = await linesOf(ctx, orderId);
  const a = await amountsOf(ctx, o.partyId, o.businessDate, lines, await shipStateOf(ctx, orderId));
  overridden(o, figuresOf(o, lines), await checkSale(ctx, await saleOf(ctx, o, lines, a, await paidOnlineOf(ctx, orderId))), 'order', 'confirmed');
  return a;
}
