// Orders (M3-08, RAD-112; ADR-007 §1, §3, §4): what a party will take. An order posts nothing; deliveries post against
// its lines. It's edited as a draft, confirmed (its number drawn, last, after the credit and price checks of M3-07),
// then closed (every line delivered, or short with a reason, RC-125) or cancelled (nothing delivered, with a reason).
// A confirmed order's lines still change, only through here, and the checks run again (§1).
import { after, salesOrderLines, salesOrders, salesOrderTexts, salesQuotes, salesTx } from '@radcore/db/sales';
import { vOrderProgress } from '@radcore/db/views';
import { getPartyById, holdParty, holdPeriod, listFilterOf, shipAddressText } from '@radcore/lib-accounts';
import { indiaDate, type In, type Out, type SalesOrderStatus } from '@radcore/lib-common';
import {
  AppError, awaitingApproval, awaitingAsIs, type Ctx, cursorOf, DATED_PAGE_KEY, defineSeries, insertOne, listScope, nextNumber, requestApproval, rowOf,
  today, withdrawPending, refuseStale,
  checkedTexts, resolvedTexts,
} from '@radcore/lib-platform';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { agentFor, agentNamed } from './agents.ts';
import { datedPage, partyName } from './party-names.ts';
import type {
  cancelOrder, closeOrder, confirmOrder, createOrder, deleteOrder, getOrder, listOrders, requestOrderOverride, updateOrder,
} from '../contract.ts';
import { checkDate, mayEdit, mayMove } from './document-rules.ts';
import { checkedLines, refuseCounterCustomer, sellingTo } from './document-lines.ts';
import { amountsForRead, frozenHeader, frozenLine, type Amounts } from './document-amounts.ts';
import { hasDeliveries, invoicedOf, netDelivered, orderDelivered } from './delivered.ts';
import { withProgress } from './order-progress.ts';
import { checkOrder, orderOverride } from './order-checks.ts';
import { namedLines, refuseWhileBooked } from './booking-holds.ts';
import { keptLines, same } from './kept-lines.ts';
import { holdOf, type HeldPicks } from './quick-bill-holds.ts';
import { listRatesOf, priceListOf } from './party-price-lists.ts';
import { labelled } from './document-lines.ts';
import { quotedRates, type FromQuote } from './quoted-rates.ts';

/** Orders' numbers (§3): SO/26-27/00001, drawn when an order is confirmed. */
export const ORDER_SERIES = defineSeries('sales.order', 'SO', { digits: 5, label: 'Sales orders' });

const header = { id: salesOrders.id, number: salesOrders.number, partyId: salesOrders.partyId, quoteId: salesOrders.quoteId,
  businessDate: salesOrders.businessDate, status: salesOrders.status, notes: salesOrders.notes, closeReason: salesOrders.closeReason,
  total: salesOrders.total };

type ShipTo = NonNullable<In<typeof createOrder>['shipTo']>;
const shipColumns = (s: ShipTo | null) =>
  ({ shipToName: s?.name ?? null, shipToAddress: s?.address ?? null, shipToStateCode: s?.stateCode ?? null });
/** A party's shipping address as a new order keeps it (RAD-254); nothing when it's the billing address. Read and copied here, so whoever
 * makes the order needn't see it. */
export async function partyShipTo(ctx: Ctx, partyId: string) {
  const p = await getPartyById(ctx, { id: partyId });
  return shipColumns(p.shipStateCode === null ? null : { name: p.name, address: shipAddressText(p), stateCode: p.shipStateCode });
}

/** The order, locked when it's to be written, within the principal's scope for `permission` (else not_found), with
 * its quote's date: an order isn't dated before its quote (§4). The quote is read apart, so only the order is locked. */
async function orderOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(salesTx(ctx).select({ ...header, owner: salesOrders.createdBy, overrideVersion: salesOrders.overrideVersion, source: salesOrders.source, agentId: salesOrders.agentId,
    overrideAfter: salesOrders.overrideAfter, updatedAt: salesOrders.updatedAt, createdAt: salesOrders.createdAt,
    stored: { placeOfSupply: salesOrders.placeOfSupply, taxable: salesOrders.taxable, cgst: salesOrders.cgst, sgst: salesOrders.sgst,
      igst: salesOrders.igst, roundOff: salesOrders.roundOff, total: salesOrders.total },
    ship: { name: salesOrders.shipToName, address: salesOrders.shipToAddress, stateCode: salesOrders.shipToStateCode } })
    .from(salesOrders).where(eq(salesOrders.id, id)), forUpdate, 'There is no such order');
  const { owner, ...order } = row;
  ctx.see(permission, { owner });
  const [quote] = order.quoteId === null ? [] : await salesTx(ctx).select({ date: salesQuotes.businessDate }).from(salesQuotes)
    .where(eq(salesQuotes.id, order.quoteId));
  return { ...order, status: order.status as SalesOrderStatus, quoteDate: quote?.date ?? null, createdBy: owner };
}

// The bound an order's date keeps from its quote (§4), if it came from one.
const fromQuote = (o: { quoteDate: string | null }) => (o.quoteDate === null ? undefined : { date: o.quoteDate, what: 'quote' });

/** The order's list (its party's, else the default) and each line with that list's rate and version for its item on the
 * order's date, filled here and never from input (the architect on RAD-113): the quick bill's preview and an accepted
 * quote's order too. A quoted line may take the quote's day's rate instead (D-075, quoted-rates.ts). */
export async function priced(ctx: Ctx, partyId: string, on: string, lines: Awaited<ReturnType<typeof checkedLines>>, quote?: FromQuote) {
  const priceListId = await priceListOf(ctx, partyId);
  const listed = await listRatesOf(ctx, priceListId, on, lines.map((l) => l.itemId));
  const rates = quote === undefined ? listed : await quotedRates(ctx, quote, { partyId, on, listId: priceListId }, lines, listed);
  return { priceListId, lines: lines.map((l, i) => ({ ...l, listRate: rates[i]?.listRate ?? null, listVersionId: rates[i]?.listVersionId ?? null })) };
}

/** Stores each line's figures that confirming freezes (the architect on RAD-112); the header's go with its status. */
async function freezeLines(ctx: Ctx, id: string, a: Amounts) {
  // The lines are numbered from 1 in order (checkedLines), as the checks read them.
  for (const [i, l] of a.lines.entries()) {
    await salesTx(ctx).update(salesOrderLines).set(frozenLine(l))
      .where(and(eq(salesOrderLines.orderId, id), eq(salesOrderLines.lineNo, i + 1)));
  }
}

/** The delivered and billed filters (RAD-256), over the whole list: only confirmed and closed orders have them. */
function progressIs(ctx: Ctx, { delivered, invoiced }: In<typeof listOrders>['filter']) {
  if (delivered === undefined && invoiced === undefined) return undefined;
  return inArray(salesOrders.id, salesTx(ctx).select({ id: vOrderProgress.orderId }).from(vOrderProgress).where(and(
    delivered === undefined ? undefined : eq(vOrderProgress.delivered, delivered),
    invoiced === undefined ? undefined : eq(vOrderProgress.invoiced, invoiced))));
}

/** GET /sales/orders (sales:read): newest first, a page at a time, the principal's own when that's their scope. */
export async function listOrdersPage(ctx: Ctx, input: In<typeof listOrders>): Promise<Out<typeof listOrders>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await salesTx(ctx).select({ ...header, createdAt: salesOrders.createdAt }).from(salesOrders).where(and(
    input.filter.status === undefined ? undefined : eq(salesOrders.status, input.filter.status),
    input.filter.partyId === undefined ? undefined : eq(salesOrders.partyId, input.filter.partyId),
    input.filter.quoteId === undefined ? undefined : eq(salesOrders.quoteId, input.filter.quoteId),
    input.filter.leadId === undefined ? undefined : inArray(salesOrders.quoteId,
      salesTx(ctx).select({ id: salesQuotes.id }).from(salesQuotes).where(eq(salesQuotes.leadId, input.filter.leadId))),
    listScope(ctx, 'sales:read', salesOrders.createdBy),
    progressIs(ctx, input.filter),
    await listFilterOf(ctx, { number: salesOrders.number, partyId: salesOrders.partyId, date: salesOrders.businessDate }, input.filter),
    after([salesOrders.businessDate, salesOrders.createdAt, salesOrders.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(salesOrders.businessDate), desc(salesOrders.createdAt), desc(salesOrders.id)).limit(input.limit + 1);
  const { items, next } = await datedPage(ctx, rows, input.limit);
  const asked = await awaitingApproval(ctx, orderOverride, items.filter((r) => r.status === 'draft').map((r) => r.id));
  return { items: await withProgress(ctx, items.map((r) => ({ ...r, status: r.status as SalesOrderStatus, waitingApproval: asked.has(r.id) }))), next };
}

/** GET /sales/orders/:id (sales:read). */
/** Takes the order's row lock, so a delivery being made at the same time waits for what the caller does next. */
export async function lockOrder(ctx: Ctx, id: string): Promise<void> {
  await orderOf(ctx, id, 'sales:read', true);
}

/** An order's sections and notes, in their places (RAD-228). */
async function orderTexts(ctx: Ctx, orderId: string): Promise<{ afterLine: number; kind: 'section' | 'note'; text: string }[]> {
  const rows = await salesTx(ctx).select({ afterLine: salesOrderTexts.afterLine, kind: salesOrderTexts.kind, text: salesOrderTexts.text })
    .from(salesOrderTexts).where(eq(salesOrderTexts.orderId, orderId)).orderBy(asc(salesOrderTexts.afterLine), asc(salesOrderTexts.seq));
  return rows.map((r) => ({ ...r, kind: r.kind === 'section' ? 'section' : 'note' }));
}

export async function getOrderById(ctx: Ctx, { id }: In<typeof getOrder>): Promise<Out<typeof getOrder>> {
  const row = await orderOf(ctx, id, 'sales:read');
  const lines = await salesTx(ctx).select().from(salesOrderLines).where(eq(salesOrderLines.orderId, id)).orderBy(asc(salesOrderLines.lineNo));
  const worked = await amountsForRead(ctx, { ...row, ...row.stored, shipToStateCode: row.ship.stateCode }, lines);
  // Each line's progress, worked out on read and never stored (the architect on RAD-112).
  const ids = lines.map((l) => l.id);
  const [delivered, invoiced] = [await netDelivered(ctx, ids), await invoicedOf(ctx, ids)];
  // Where its override stands (auditor-3 on #278): a request waiting, one approved for it (confirming checks it still
  // fits), or neither. A change clears an approved one.
  const pending = await awaitingAsIs(ctx, orderOverride, id);
  const override = pending ? 'pending' as const : row.overrideVersion !== null ? 'approved' as const : 'none' as const;
  const { source, ship, updatedAt, agentId, ...rest } = row;
  const [read] = await withProgress(ctx, [rest]);
  return { ...read!, version: updatedAt.toISOString(), shipTo: ship.stateCode === null ? null : { ...ship, stateCode: ship.stateCode }, fromJob: source === 'job', partyName: await partyName(ctx, row.partyId), agent: await agentNamed(ctx, agentId), amounts: worked.amounts, override, texts: await orderTexts(ctx, id),
    lines: (await labelled(ctx, worked.lines)).map((l) => ({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, sku: l.sku, name: l.name, qty: l.qty,
      rate: l.rate, discountPercent: l.discountPercent, amounts: l.amounts, delivered: delivered.get(l.id) ?? '0',
      invoiced: invoiced.get(l.id) ?? '0' })) };
}

/** POST /sales/orders (sales:write): a draft. */
export function addOrder(ctx: Ctx, input: In<typeof createOrder>): Promise<Out<typeof createOrder>> {
  return addOrderFor(ctx, input);
}

/** The quick bill's order (RAD-115), reached by no route: the only one that may be for the Counter customer. Its own
 * function, not an option on addOrder, since a route passes its service a third argument. */
export function addCounterOrder(ctx: Ctx, input: In<typeof createOrder>, counter: { job?: JobBill | undefined; handedOver: boolean }): Promise<Out<typeof createOrder>> {
  return addOrderFor(ctx, input, counter);
}

/** What makes a quick bill a job's (ADR-011 §6), set only by lib-service: which lines are warranty lines, by position. */
export type JobBill = Readonly<{ warranty: readonly boolean[] }>;

async function refuseWhileHeld(ctx: Ctx, id: string, what: string): Promise<void> {
  // A held quick bill is confirmed only by completing it, which takes its planned payments first: its override was
  // approved on them, so confirming or changing it here would sell on that approval without them (RAD-115).
  if (await holdOf(ctx, id) !== null) {
    throw new AppError('quick_bill_held', `This order is a quick bill held for approval: complete it through the quick bill, or delete it, rather than ${what} it`);
  }
}

async function addOrderFor(ctx: Ctx, input: In<typeof createOrder>, counter?: { job?: JobBill | undefined; handedOver: boolean }): Promise<Out<typeof createOrder>> {
  const job = counter?.job;
  checkDate(input.businessDate, today());
  if (counter === undefined) await refuseCounterCustomer(ctx, input.partyId);
  // A job's bill finishes the job (D-073).
  await sellingTo(ctx, input.partyId, job !== undefined);
  const agentId = await agentFor(ctx, input.agentId, null);
  const { priceListId, lines } = await priced(ctx, input.partyId, input.businessDate, await checkedLines(ctx, input.lines));
  const texts = checkedTexts(input.texts, lines.length);
  const tx = salesTx(ctx);
  const row = await insertOne(tx.insert(salesOrders).values({ partyId: input.partyId, businessDate: input.businessDate, notes: input.notes,
    priceListId, agentId, ...(input.shipTo === undefined ? await partyShipTo(ctx, input.partyId) : shipColumns(input.shipTo)),
    ...(job === undefined ? {} : { source: 'job' }), handedOver: counter?.handedOver === true }).returning({ id: salesOrders.id }));
  await tx.insert(salesOrderLines).values(lines.map((l, i) => ({ ...l, orderId: row.id, warranty: job?.warranty[i] === true })));
  if (texts.length > 0) await tx.insert(salesOrderTexts).values(texts.map((t) => ({ ...t, orderId: row.id })));
  return row;
}

/** The order's lines as changed: a line that stays keeps its id, which a booking or a delivery may name (RAD-278). */
async function writeLines(ctx: Ctx, orderId: string, lines: Awaited<ReturnType<typeof priced>>['lines']) {
  const tx = salesTx(ctx);
  const old = await tx.select({ id: salesOrderLines.id, lineNo: salesOrderLines.lineNo, itemId: salesOrderLines.itemId, qty: salesOrderLines.qty,
    rate: salesOrderLines.rate, discountPercent: salesOrderLines.discountPercent }).from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId));
  const kept = keptLines(old, lines, await namedLines(ctx, orderId));
  if ('refused' in kept) {
    const { lineNo, why } = kept.refused;
    if (why === 'live') {
      throw new AppError('booking_live', `Line ${String(lineNo)} has a vehicle booked on it, so it stays as it is: cancel its booking first`);
    }
    throw new AppError('line_named', `Line ${String(lineNo)} was on a booking or a delivery that was cancelled, so it stays on the order `
      + 'with its item: its quantity and price can change');
  }
  const gone = old.filter((o) => !kept.ids.includes(o.id)).map((o) => o.id);
  if (gone.length > 0) await tx.delete(salesOrderLines).where(inArray(salesOrderLines.id, gone));
  // Out of the way first: line numbers are unique within the order, and a kept line may take another's.
  for (const o of old) {
    if (!gone.includes(o.id)) await tx.update(salesOrderLines).set({ lineNo: o.lineNo + 1000 }).where(eq(salesOrderLines.id, o.id));
  }
  for (const [i, l] of lines.entries()) {
    const id = kept.ids[i];
    if (id !== undefined) await tx.update(salesOrderLines).set({ ...l, warranty: false }).where(eq(salesOrderLines.id, id));
    else await tx.insert(salesOrderLines).values({ ...l, orderId });
  }
}

/** PUT /sales/orders/:id (sales:write): a draft, or a confirmed order's lines through the checks again (§1). A
 * confirmed order whose new lines the checks would stop is refused (`change_over_checks`, naming each issue): an
 * override is approved for a draft's confirmation, so such a change is a new order (auditor-3 on #278; the architect on
 * RAD-112). A change the checks pass still saves; one that leaves the lines and ship-to state alone isn't checked again. */
export async function changeOrder(ctx: Ctx, { id, ...input }: In<typeof updateOrder>): Promise<Out<typeof updateOrder>> {
  // A confirmed order's change is checked and its amounts stored again, as at its confirmation, so it holds the period
  // first, as confirming does (ADR-006 §1; auditor-2 on #282): the date read unlocked, then the order locked, and it
  // must still be the confirmed order on that date. A draft's change posts nothing and stores nothing frozen.
  const seen = await orderOf(ctx, id, 'sales:write');
  if (seen.status === 'confirmed') await holdPeriod(ctx, seen.businessDate);
  const now = await orderOf(ctx, id, 'sales:write', true);
  refuseStale(input.version, now.updatedAt); // before any other check
  if (now.status === 'confirmed' && (seen.status !== 'confirmed' || now.businessDate !== seen.businessDate)) {
    throw new AppError('version_changed', 'This order changed while it was being changed: change it again');
  }
  mayEdit('order', now.status, true);
  await refuseWhileHeld(ctx, id, 'change');
  if (now.status === 'confirmed' && (input.partyId !== now.partyId || input.businessDate !== now.businessDate)) {
    throw new AppError('party_fixed', 'A confirmed order keeps its customer and date; only its lines change');
  }
  checkDate(input.businessDate, today(), fromQuote(now));
  // A draft or posted delivery fixes the order's lines: close the order short instead. A cancelled one doesn't.
  if (await hasDeliveries(ctx, id)) throw new AppError('order_delivered', 'This order has deliveries, so its lines are fixed');
  if (input.partyId !== now.partyId) await refuseCounterCustomer(ctx, input.partyId);
  await sellingTo(ctx, input.partyId, input.partyId === now.partyId);
  const { priceListId, lines } = await priced(ctx, input.partyId, input.businessDate, await checkedLines(ctx, input.lines),
    now.quoteId === null ? undefined : { id: now.quoteId, madeOn: indiaDate(new Date(now.createdAt)) });
  const texts = await resolvedTexts(input.texts, () => orderTexts(ctx, id), lines.length);
  const tx = salesTx(ctx);
  // Left out, the order keeps its own ship-to, or takes the new party's when the party changed.
  const ship = input.shipTo !== undefined ? shipColumns(input.shipTo) : input.partyId !== now.partyId ? await partyShipTo(ctx, input.partyId) : {};
  const agentId = await agentFor(ctx, input.agentId, now.agentId);
  // The agent, notes and wording change no price or credit, so a confirmed order takes them without the checks: one
  // confirmed on an override would fail them again (RAD-278).
  const old = await tx.select({ itemId: salesOrderLines.itemId, qty: salesOrderLines.qty, rate: salesOrderLines.rate,
    discountPercent: salesOrderLines.discountPercent }).from(salesOrderLines).where(eq(salesOrderLines.orderId, id)).orderBy(asc(salesOrderLines.lineNo));
  // The stored GST must already be for the ship-to state: a Shopify edit writes a new state on the order before it calls here.
  const goodsKept = now.status === 'confirmed' && (input.shipTo === undefined || (input.shipTo?.stateCode ?? null) === now.ship.stateCode)
    && (now.ship.stateCode === null || now.ship.stateCode === now.stored.placeOfSupply)
    && old.length === lines.length && old.every((o, i) => same(o, lines[i]!));
  await tx.update(salesOrders).set({ partyId: input.partyId, businessDate: input.businessDate, notes: input.notes, priceListId: goodsKept ? undefined : priceListId, agentId, ...ship })
    .where(eq(salesOrders.id, id));
  if (!goodsKept) await writeLines(ctx, id, lines);
  await tx.delete(salesOrderTexts).where(eq(salesOrderTexts.orderId, id));
  if (texts.length > 0) await tx.insert(salesOrderTexts).values(texts.map((t) => ({ ...t, orderId: id })));
  if (goodsKept) return {};
  // A draft's lines changing makes any override approved for the old ones stale; it's asked for again.
  await tx.update(salesOrders).set({ overrideVersion: null, overrideAfter: null }).where(eq(salesOrders.id, id));
  if (now.status === 'confirmed') {
    await holdParty(ctx, now.partyId); // ADR-006 §1's step 3, after the order and before the check
    // Its lines changed, so what it stores is worked out again for them, as at its confirmation. Every line is, at the
    // order's own date: an unchanged line comes out the same unless lib-gst's rate for that date was corrected since.
    const a = await checkOrder(ctx, id, { ...input, overrideVersion: null, overrideAfter: null, createdBy: now.createdBy }).catch((e: unknown) => {
      if (!(e instanceof AppError) || e.code !== 'needs_override') throw e;
      // The way forward (the architect on RAD-112): more goods go on a new order, through its own override; a price or
      // discount the checks refuse means closing this one short and raising it again.
      throw new AppError('change_over_checks', 'This order keeps its lines: these need an override, which only a draft order gets. '
        + 'Put extra goods on a new order, or close this one short and raise it again for a new price or discount', e.issues);
    });
    await freezeLines(ctx, id, a);
    await tx.update(salesOrders).set(frozenHeader(a)).where(eq(salesOrders.id, id));
  }
  return {};
}

/** DELETE /sales/orders/:id (sales:write): a draft only. Its quote stays accepted. A job's held bill is dropped on its job (`use_job`). */
export const dropOrder = (ctx: Ctx, { id }: In<typeof deleteOrder>): Promise<Out<typeof deleteOrder>> => dropDraft(ctx, id, false);

/** A job's held bill thrown away (ADR-011 §6), called by lib-service and by no route, after it clears the job's `order_id`. */
export const dropJobBill = (ctx: Ctx, id: string): Promise<Out<typeof deleteOrder>> => dropDraft(ctx, id, true);

async function dropDraft(ctx: Ctx, id: string, job: boolean): Promise<Out<typeof deleteOrder>> {
  const now = await orderOf(ctx, id, 'sales:write', true);
  mayEdit('order', now.status);
  const [{ source } = { source: null }] = await salesTx(ctx).select({ source: salesOrders.source }).from(salesOrders).where(eq(salesOrders.id, id));
  ctx.see('sales:write', { owner: now.createdBy });
  if (!job && source === 'job') throw new AppError('use_job', 'This is a job’s held bill: complete or drop it on its job');
  if (job && (source !== 'job' || await holdOf(ctx, id) === null)) throw new AppError('not_held', 'This order isn’t a job’s held bill');
  // A pending override request goes with it, superseded (the architect on RAD-114).
  await withdrawPending(ctx, orderOverride, id);
  await salesTx(ctx).delete(salesOrders).where(eq(salesOrders.id, id));
  return {};
}

/** POST /sales/orders/:id/confirm (sales:write): the credit and price checks (M3-07) first, refused with their issues
 * unless an override was approved for them (sales:override); then its number, drawn as the last step (§3). */
export const confirmOrderNow = (ctx: Ctx, { id }: In<typeof confirmOrder>): Promise<Out<typeof confirmOrder>> => confirmFor(ctx, id);

/** The quick bill's confirm, reached by no route: its price checks judge the units being billed (D-105). */
export const confirmCounterOrder = (ctx: Ctx, id: string, picks: HeldPicks): Promise<Out<typeof confirmOrder>> => confirmFor(ctx, id, picks);

async function confirmFor(ctx: Ctx, id: string, picks?: HeldPicks): Promise<Out<typeof confirmOrder>> {
  // ADR-006 §1: the period lock first, by the order's date read unlocked; then the order, locked, still on that date, as
  // a delivery's posting does, so a confirmation and a delivery never wait on each other in opposite orders (auditor-2
  // on #247).
  const held = (await orderOf(ctx, id, 'sales:write')).businessDate;
  await holdPeriod(ctx, held);
  const now = await orderOf(ctx, id, 'sales:write', true);
  if (now.businessDate !== held) throw new AppError('version_changed', 'This order changed while it was being confirmed: confirm it again');
  mayMove('order', now.status, 'confirmed');
  await refuseWhileHeld(ctx, id, 'confirm');
  checkDate(now.businessDate, today(), fromQuote(now));
  await sellingTo(ctx, now.partyId, true);
  // ADR-006 §1's step 3: the party, after the order, so two sales to it take turns at the credit check (ADR-007 §9).
  await holdParty(ctx, now.partyId);
  // The checks run on the amounts it then stores: its credit check judges the total it's confirmed at.
  const a = await checkOrder(ctx, id, now, picks);
  await freezeLines(ctx, id, a);
  const number = await nextNumber(ctx, ORDER_SERIES, now.businessDate);
  await salesTx(ctx).update(salesOrders).set({ status: 'confirmed', number, ...frozenHeader(a) }).where(eq(salesOrders.id, id));
  return { number };
}

/** POST /sales/orders/:id/close (sales:write): closed when every line is delivered; closed short otherwise, which
 * releases what's undelivered and needs a reason (RC-125). */
export async function closeOrderNow(ctx: Ctx, { id, reason }: In<typeof closeOrder>): Promise<Out<typeof closeOrder>> {
  const now = await orderOf(ctx, id, 'sales:write', true);
  mayMove('order', now.status, 'closed');
  const short = !(await orderDelivered(ctx, id)).all;
  if (short && reason === undefined) {
    throw new AppError('reason_required', 'Lines are still undelivered: say why the order closes short',
      [{ path: ['reason'], code: 'required', message: 'Say why, in your own words' }]);
  }
  if (short) await refuseWhileBooked(ctx, id, 'close');
  await salesTx(ctx).update(salesOrders).set({ status: 'closed', closeReason: short ? reason ?? null : null }).where(eq(salesOrders.id, id));
  return { short };
}

/** POST /sales/orders/:id/cancel (sales:write): only while nothing on it has been delivered, with a reason. */
export async function cancelOrderNow(ctx: Ctx, { id, reason }: In<typeof cancelOrder>): Promise<Out<typeof cancelOrder>> {
  const now = await orderOf(ctx, id, 'sales:write', true);
  mayMove('order', now.status, 'cancelled');
  if ((await orderDelivered(ctx, id)).any) {
    throw new AppError('order_delivered', 'Goods have gone on this order: close it short instead');
  }
  await refuseWhileBooked(ctx, id, 'cancel');
  await salesTx(ctx).update(salesOrders).set({ status: 'cancelled', closeReason: reason }).where(eq(salesOrders.id, id));
  return {};
}

/** POST /sales/orders/:id/override (sales:write): asks someone holding sales:override to approve the draft's issues. */
export async function askOrderOverride(ctx: Ctx, { id }: In<typeof requestOrderOverride>): Promise<Out<typeof requestOrderOverride>> {
  const now = await orderOf(ctx, id, 'sales:write', true);
  mayEdit('order', now.status);
  return requestApproval(ctx, orderOverride, id);
}
