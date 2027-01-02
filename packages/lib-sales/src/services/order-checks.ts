// An order's credit and price checks (M3-07's checkSale, at 'confirm'; RC-061, RC-131) and their override (RAD-112).
// Confirming an order with an issue (over its party's limit, a bill overdue, a line below cost or over its discount)
// needs an approved override first (sales:override, through defineApproval, RAD-38). The approval
// records the version it approved on the order; confirming takes it while the order and its issues still hash to it,
// so a changed line, a payment or a new cost in between makes it stale.
import { deliveries, priceListVersions, salesOrderLines, salesOrders, salesTx } from '@radcore/db/sales';
import { asPrice, asWritten, dec, roundRate } from '@radcore/lib-common';
import { AppError, versionHash, type Ctx } from '@radcore/lib-platform';
import { itemLabels } from '@radcore/lib-stock';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { checkSale, overridden, overrideApproval, toldTo, type ApprovedThrough, type SaleCheck, type SaleCheckResult } from './checks.ts';
import { deliveredNotInvoiced } from './delivered.ts';
import { amountsOf, type Amounts } from './document-amounts.ts';
import { listRateBeforeTax, netRate } from './document-rules.ts';
import { heldPaid, holdOf, type HeldPicks } from './quick-bill-holds.ts';

type Order = { partyId: string; businessDate: string; createdBy: string };
type Line = { itemId: string; qty: string; rate: string; discountPercent: string; listRate: string | null; listTaxInclusive: boolean | null; warranty?: boolean;
  serials?: string[] };

// Each line with its list rate as priced and whether its version includes GST.
const storedLines = (ctx: Ctx, orderId: string) => salesTx(ctx).select({ itemId: salesOrderLines.itemId, qty: salesOrderLines.qty,
  rate: salesOrderLines.rate, discountPercent: salesOrderLines.discountPercent, listRate: salesOrderLines.listRate, warranty: salesOrderLines.warranty,
  listTaxInclusive: priceListVersions.taxInclusive }).from(salesOrderLines)
  .leftJoin(priceListVersions, eq(priceListVersions.id, salesOrderLines.listVersionId))
  .where(eq(salesOrderLines.orderId, orderId)).orderBy(asc(salesOrderLines.lineNo));
// Each with the units a quick bill names for it (D-105): the ones being billed, else a held bill's picks.
const linesOf = async (ctx: Ctx, orderId: string, billed?: HeldPicks) => {
  const lines = await storedLines(ctx, orderId);
  const picks = new Map((billed ?? (await holdOf(ctx, orderId))?.picks)?.map((p) => [p.lineNo, p.serials]));
  return lines.map((l, i) => ({ ...l, serials: picks.get(i + 1) ?? [] }));
};

// An online order (RC-139): where its goods go, which decides its place of supply, and what was paid in the store, which its
// credit check takes as paid now, as a held quick bill's planned payments are. Read under the order's own scope.
const onlineOf = async (ctx: Ctx, orderId: string) => {
  const [o] = await salesTx(ctx).select({ state: salesOrders.shipToStateCode, paid: salesOrders.paidOnline, createdBy: salesOrders.createdBy })
    .from(salesOrders).where(eq(salesOrders.id, orderId));
  const may = o !== undefined && (ctx.can('sales:write', { owner: o.createdBy }) || ctx.can('sales:override', { owner: o.createdBy }));
  // The state is the order's own, null for its billing address (RAD-254).
  return { state: o?.state, paid: may ? o.paid ?? undefined : undefined };
};

/** What an override approves of the order: its party, date and lines, as plain JSON (RAD-38). */
const figuresOf = (o: Omit<Order, 'createdBy'>, lines: readonly Line[]) =>
  ({ partyId: o.partyId, businessDate: o.businessDate, lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, rate: l.rate, discountPercent: l.discountPercent, listRate: l.listRate,
    listTaxInclusive: l.listTaxInclusive })) });

/** What the order asks checkSale at confirmation: its total as worked out to be stored (the architect on RAD-112), each
 * line at its rate after discount against its stored list rate before GST at the line's rate (the architect on RAD-113),
 * from the sellable places together, since an order names no place, judged by its maker's discount limit (RAD-112). */
async function saleOf(ctx: Ctx, o: Order, lines: readonly Line[], a: Amounts, paidNow?: string): Promise<SaleCheck> {
  return {
    stage: 'confirm', partyId: o.partyId, on: o.businessDate, pricedBy: o.createdBy, adds: a.totals.total,
    ...(paidNow === undefined ? {} : { paidNow }),
    notInvoiced: await deliveredNotInvoiced(ctx, o.partyId),
    lines: lines.map((l, i) => ({ itemId: l.itemId, locationId: null, rate: l.warranty === true ? null : netRate(l.rate, l.discountPercent), serials: l.serials ?? [],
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
  const online = await onlineOf(ctx, id);
  const paid = await heldPaid(ctx, id) ?? online.paid ?? null;
  const amounts = await amountsOf(ctx, order.partyId, order.businessDate, lines, online.state);
  return { figures: figuresOf(order, lines), sale: await saleOf(ctx, order, lines, amounts, paid ?? undefined), total: amounts.totals.total };
}

export const orderOverride = overrideApproval({
  kind: 'sales-order-override',
  table: 'sales_orders',
  parts: ['sales_order_lines'],
  // A list price is for who may see prices: the sent copy leaves it out, the hashed one keeps it (RAD-277).
  shown: (ctx, v) => ctx.can('prices:read') ? v : { ...v, figures: figuresOf(v.figures as Order, (v.figures as { lines: Line[] }).lines
    .map((l) => ({ ...l, listRate: null, listTaxInclusive: null }))) },
  read: readOrder,
  // A workshop bill's row names its job (W12), from the note the job's bill writes on its order ("Job S011").
  refs: async (ctx, ids) => new Map((await salesTx(ctx).select({ id: salesOrders.id, notes: salesOrders.notes, owner: salesOrders.createdBy }).from(salesOrders)
    .where(and(inArray(salesOrders.id, [...ids]), eq(salesOrders.source, 'job'))))
    .filter((o) => ctx.can('sales:read', { owner: o.owner })).map((o) => [o.id, o.notes?.replace(/^Job /, '') ?? null])),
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
  const online = await onlineOf(ctx, orderId);
  return checkSale(ctx, await saleOf(ctx, o, lines, await amountsOf(ctx, o.partyId, o.businessDate, lines, online.state), online.paid));
}

/**
 * What a confirmed order's approved override lets its plain delivery and invoice through on (RAD-234): its approved issue
 * kinds and figure, with the version that names the approval. Null, so the stage asks for its own, unless the order is
 * confirmed or closed, has a recorded figure, and judged again now still hashes to the version approved (so its lines are as
 * approved and its issues are of exactly the kinds approved). The caller holds the order's lock. Reads only.
 */
export async function approvalOf(ctx: Ctx, orderId: string): Promise<(ApprovedThrough & { version: string }) | null> {
  const [o] = await salesTx(ctx).select({ partyId: salesOrders.partyId, businessDate: salesOrders.businessDate, createdBy: salesOrders.createdBy,
    status: salesOrders.status, version: salesOrders.overrideVersion, after: salesOrders.overrideAfter }).from(salesOrders).where(eq(salesOrders.id, orderId));
  if (o === undefined || !ctx.can('sales:read', { owner: o.createdBy }) || !['confirmed', 'closed'].includes(o.status) || o.version === null || o.after === null) return null;
  const now = await orderCheckNow(ctx, orderId, o);
  const same = versionHash({ figures: figuresOf(o, await linesOf(ctx, orderId)), issues: now.issues }) === o.version;
  return same ? { orderId, kinds: now.issues.map((i) => i.code), after: o.after, version: o.version } : null;
}

/** Runs a stage's own check; when it asks for an override because the order's approval (still the order's) was outgrown, it
 * says so (RAD-234): the issues are of approved kinds, and the customer now owes more than was approved. */
export function sayOutgrown(approval: ApprovedThrough | null, r: SaleCheckResult, check: () => void): void {
  try {
    check();
  } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'needs_override' || approval === null || !r.issues.every((i) => approval.kinds.includes(i.code))
      || !dec(r.credit.after).gt(dec(approval.after))) throw e;
    throw new AppError(e.code, `${e.message}: the order’s approval no longer covers it, as the customer now owes more than was approved`, e.issues);
  }
}

/** The order, among these, whose approved override a posted delivery or invoice carries (its version on its row, RAD-234): the
 * approval that let it through. Null when it went through its own, or the order isn't the principal's to see. */
export async function approvedBy(ctx: Ctx, version: string | null, orderIds: readonly string[]): Promise<{ id: string; number: string } | null> {
  if (version === null || orderIds.length === 0) return null;
  const [o] = await salesTx(ctx).select({ id: salesOrders.id, number: salesOrders.number, owner: salesOrders.createdBy }).from(salesOrders)
    .where(and(inArray(salesOrders.id, [...orderIds]), eq(salesOrders.overrideVersion, version)));
  return o?.number != null && ctx.can('sales:read', { owner: o.owner }) ? { id: o.id, number: o.number } : null;
}

/** Takes the share lock of the orders of these deliveries, by id, before the party is held (ADR-006 §1), so what an invoice
 * reads of their approval can't change under it. Answers their ids, or null when any isn't the principal's to see, which
 * leaves its approval out of the check. */
export async function lockOrdersOf(ctx: Ctx, deliveryIds: readonly string[]): Promise<string[] | null> {
  if (deliveryIds.length === 0) return [];
  const tx = salesTx(ctx);
  const ids = [...new Set((await tx.select({ orderId: deliveries.orderId }).from(deliveries).where(inArray(deliveries.id, [...deliveryIds]))).map((r) => r.orderId))];
  const rows = await tx.select({ id: salesOrders.id, owner: salesOrders.createdBy }).from(salesOrders).where(inArray(salesOrders.id, ids))
    .orderBy(asc(salesOrders.id)).for('share');
  const seen = new Map(rows.map((r) => [r.id, ctx.can('sales:read', { owner: r.owner })]));
  return [...seen.values()].every(Boolean) ? [...seen.keys()] : null;
}

/** For a quick bill's preview (RAD-115, the architect): the issue codes confirming these lines would raise, as the
 * save would judge them with its receipts taken first (`paidNow`, as a hold's are). Reads only, and answers codes only,
 * never a cost or a balance. */
export async function orderIssues(ctx: Ctx, o: Order, lines: readonly Line[], paid: string): Promise<string[]> {
  const sale = await saleOf(ctx, o, lines, await amountsOf(ctx, o.partyId, o.businessDate, lines, null), paid);
  const { issues } = await checkSale(ctx, sale);
  const told = toldTo(ctx, issues).map((i) => i.code);
  // Only a hidden cost reason: the preview still says approval is needed (D-095).
  return issues.length > 0 && told.length === 0 ? ['needs_approval'] : told;
}

/**
 * Runs the order's checks at confirmation, on the amounts it's about to store. With issues it's refused,
 * `needs_override`, naming each, unless an override was approved for exactly this order and these issues. Answers the
 * amounts, for the caller to store.
 */
export async function checkOrder(ctx: Ctx, orderId: string, o: Order & { overrideVersion: string | null; overrideAfter: string | null },
  billed?: HeldPicks): Promise<Amounts> {
  const lines = await linesOf(ctx, orderId, billed);
  const online = await onlineOf(ctx, orderId);
  const a = await amountsOf(ctx, o.partyId, o.businessDate, lines, online.state);
  const sale = await saleOf(ctx, o, lines, a, online.paid);
  const r = await checkSale(ctx, sale);
  const items = await itemLabels(ctx, r.issues.flatMap((i) => (i.code === 'over_discount' ? [lines[i.line]!.itemId] : [])));
  // A discount refusal says what was compared (RAD-277): the typed rate, and the list price for who may see prices.
  overridden(ctx, o, figuresOf(o, lines), r, 'order', 'confirmed', (i) => {
    if (i.code !== 'over_discount') return undefined;
    const { itemId, rate, discountPercent } = lines[i.line]!;
    const off = dec(discountPercent).gt('0') ? ` less ${asWritten(discountPercent)}%` : '';
    const list = ctx.can('prices:read') ? ` of ₹${asPrice(roundRate(sale.lines[i.line]!.listRate!))} before GST` : '';
    return `${items.get(itemId)?.name ?? 'This line'}: ₹${asPrice(rate)}${off} is further below its list price${list} than your discount limit allows`;
  });
  return a;
}
