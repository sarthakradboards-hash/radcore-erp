// Deliveries (M3-08, RAD-112; ADR-007 §1–§4, §9; ADR-006 §4–§6, F5): an order's goods out of one place, the person
// naming the batches they picked and each serialised unit. A draft is changed freely and thrown away freely. Posting
// runs the party's credit check again (M3-07, at 'deliver'), takes the goods out at the place's average (the stock
// engine, which writes each unit's `delivered` event), parks their cost in Goods Delivered Not Invoiced (entry
// `delivery`: Dr GDNI, Cr Stock in Hand by item and place), and draws its number (DC) last. An order every line of
// which has gone is closed. Only cancelling (M3-10, RAD-114) changes a posted one.
import { after, deliveries, deliveryCouriers, deliveryLines, salesOrderLines, salesOrders, salesTx } from '@radcore/db/sales';
import { listFilterOf, holdParty, holdPeriod, postEntry, type JournalLine } from '@radcore/lib-accounts';
import { asQuantity, dec, type In, type Out, type Quantity, quantityString, roundMoney, roundQty } from '@radcore/lib-common';
import {
  AppError, awaitingAsIs, type Ctx, cursorOf, DATED_PAGE_KEY, defineSeries, insertOne, listScope, nextNumber, pageRows, requestApproval, rowOf, today,
  withdrawPending, wrongStatus,
} from '@radcore/lib-platform';
import { checkPlace, checkQuantity, postStock, unstockedItems } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type {
  createDelivery, deleteDelivery, getDelivery, listDeliveries, listToInvoice, postDelivery, requestDeliveryOverride, setDeliveryCourier,
  updateDelivery,
} from '../contract.ts';
import { netDelivered, orderDelivered, picksOf, returnedOf } from './delivered.ts';
import { swapped, swapsShown } from './swapped.ts';
import { stillToInvoice } from './document-counts.ts';
import { INVOICE_LAG_DAYS } from './invoice-post.ts';
import { bookingsDelivered, linesDone, lockLiveBookings } from './booking-holds.ts';
import type { ApprovedThrough } from './checks.ts';
import { approvedBy } from './order-checks.ts';
import { checkDelivery, deliveryLinesOf, deliveryOverride, pricedLines } from './delivery-checks.ts';
import { checkDate } from './document-rules.ts';
import { atPath, labelled, numberedBatches } from './document-lines.ts';
import { datedPage, partyName, partyNames } from './party-names.ts';

type LineIn = In<typeof createDelivery>['lines'][number];
type Status = 'draft' | 'posted' | 'cancelled';

/** Deliveries' numbers (ADR-007 §3): DC/26-27/00001, drawn when a delivery posts. */
export const DELIVERY_SERIES = defineSeries('sales.delivery', 'DC', { digits: 5, label: 'Delivery challans' });

const header = { id: deliveries.id, number: deliveries.number, orderId: deliveries.orderId, partyId: deliveries.partyId,
  locationId: deliveries.locationId, businessDate: deliveries.businessDate, status: deliveries.status, notes: deliveries.notes };
const q = (s: string) => quantityString().parse(s);
/** The to-invoice list's page key: it sorts by date then id, with no saved-at moment (RAD-178). */
const TO_INVOICE_KEY = z.object({ date: z.iso.date(), id: z.uuid() });

/** The delivery, locked when it's to be written, within the principal's scope for `permission` (else not_found). */
export async function deliveryOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(salesTx(ctx).select({ ...header, owner: deliveries.owner, createdBy: deliveries.createdBy,
    overrideVersion: deliveries.overrideVersion, overrideAfter: deliveries.overrideAfter }).from(deliveries).where(eq(deliveries.id, id)), forUpdate, 'There is no such delivery');
  // Its order's owner's, whoever made it (ADR-007 §1).
  ctx.see(permission, { owner: row.owner });
  return row;
}

/** The order a delivery is against: one the principal may see (sales:read), and confirmed. Locked as a delivery posts,
 * so two deliveries of one order take turns over what's left of it. */
async function orderFor(ctx: Ctx, orderId: string, forUpdate = false) {
  const sel = salesTx(ctx).select({ id: salesOrders.id, partyId: salesOrders.partyId, businessDate: salesOrders.businessDate,
    status: salesOrders.status, owner: salesOrders.createdBy, source: salesOrders.source }).from(salesOrders).where(eq(salesOrders.id, orderId));
  const [order] = forUpdate ? await sel.for('update') : await sel;
  if (order === undefined) {
    throw new AppError('not_found', 'There is no such order', [{ path: ['orderId'], code: 'unknown', message: 'Choose an order' }]);
  }
  ctx.see('sales:read', { owner: order.owner });
  if (order.status !== 'confirmed') throw new AppError('wrong_status', `This order is ${order.status}: only a confirmed order is delivered`);
  return order;
}

/**
 * A delivery's lines against its order: each names one of the order's lines (`not_on_source`), in a quantity its item's
 * unit allows, and no more than is left of it to deliver, net of what's gone and come back (`over_quantity`).
 */
async function checkedLines(ctx: Ctx, orderId: string, lines: readonly LineIn[]) {
  const ordered = new Map((await salesTx(ctx).select({ id: salesOrderLines.id, itemId: salesOrderLines.itemId, qty: salesOrderLines.qty })
    .from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId))).map((l) => [l.id, l]));
  const gone = await netDelivered(ctx, [...ordered.keys()]);
  const asked = new Map<string, ReturnType<typeof dec>>();
  const rows = [];
  for (const [n, l] of lines.entries()) {
    const line = ordered.get(l.orderLineId);
    if (line === undefined) {
      throw new AppError('not_on_source', 'A line isn’t on this order', [{ path: ['lines', n, 'orderLineId'], code: 'not_on_source', message: 'Choose one of the order’s lines' }]);
    }
    await checkQuantity(ctx, line.itemId, l.qty).catch(atPath(['lines', n, 'qty']));
    const total = (asked.get(line.id) ?? dec('0')).plus(dec(l.qty));
    asked.set(line.id, total);
    const left = dec(line.qty).minus(dec(gone.get(line.id) ?? '0'));
    if (total.gt(left)) {
      throw new AppError('over_quantity', 'That’s more than is left of the order to deliver',
        [{ path: ['lines', n, 'qty'], code: 'over_quantity', message: `${asQuantity(left)} left to deliver` }]);
    }
    rows.push({ lineNo: n + 1, orderLineId: line.id, itemId: line.itemId, qty: l.qty, picks: { batches: l.batches, serials: l.serials } });
  }
  return rows;
}

/** The courier details of these deliveries, in one query. */
async function couriersOf(ctx: Ctx, ids: readonly string[]) {
  const rows = await salesTx(ctx).select({ id: deliveryCouriers.deliveryId, name: deliveryCouriers.courier,
    trackingNumber: deliveryCouriers.trackingNumber, deliveredOn: deliveryCouriers.deliveredOn }).from(deliveryCouriers).where(inArray(deliveryCouriers.deliveryId, [...ids]));
  return new Map(rows.map(({ id, ...courier }) => [id, courier]));
}

/** GET /sales/deliveries (sales:read): newest first, a page at a time, the principal's own when that's their scope. */
export async function listDeliveriesPage(ctx: Ctx, input: In<typeof listDeliveries>): Promise<Out<typeof listDeliveries>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await salesTx(ctx).select({ ...header, createdAt: deliveries.createdAt }).from(deliveries).where(and(
    input.filter.status === undefined ? undefined : eq(deliveries.status, input.filter.status),
    input.filter.partyId === undefined ? undefined : eq(deliveries.partyId, input.filter.partyId),
    input.filter.orderId === undefined ? undefined : eq(deliveries.orderId, input.filter.orderId),
    await listFilterOf(ctx, { number: deliveries.number, partyId: deliveries.partyId, date: deliveries.businessDate }, input.filter),
    listScope(ctx, 'sales:read', deliveries.owner),
    after([deliveries.businessDate, deliveries.createdAt, deliveries.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(deliveries.businessDate), desc(deliveries.createdAt), desc(deliveries.id)).limit(input.limit + 1);
  const { items, next } = await datedPage(ctx, rows, input.limit);
  const couriers = await couriersOf(ctx, items.map((r) => r.id));
  return { items: items.map((r) => ({ ...r, status: r.status as Status, courier: couriers.get(r.id) ?? null })), next };
}

/** GET /sales/deliveries/:id (sales:read). */
export async function getDeliveryById(ctx: Ctx, { id }: In<typeof getDelivery>): Promise<Out<typeof getDelivery>> {
  // The maker and override version go too, and the contract's answer leaves them out.
  const d = await deliveryOf(ctx, id, 'sales:read');
  const lines = await salesTx(ctx).select({ id: deliveryLines.id, lineNo: deliveryLines.lineNo, orderLineId: deliveryLines.orderLineId,
    itemId: deliveryLines.itemId, qty: deliveryLines.qty, picks: deliveryLines.picks, value: deliveryLines.value, taxable: deliveryLines.taxable,
    gst: deliveryLines.gst, itemName: deliveryLines.itemName }).from(deliveryLines).where(eq(deliveryLines.deliveryId, id)).orderBy(asc(deliveryLines.lineNo));
  const left = await leftToInvoice(ctx, lines, d.status === 'posted');
  // Its order's ship-to: an order with a delivery is no longer edited.
  const [ship] = await salesTx(ctx).select({ owner: salesOrders.createdBy, name: salesOrders.shipToName, address: salesOrders.shipToAddress, stateCode: salesOrders.shipToStateCode, handedOver: salesOrders.handedOver })
    .from(salesOrders).where(eq(salesOrders.id, d.orderId));
  // An order's maker owns its delivery, which this person has just read.
  if (ship !== undefined) ctx.see('sales:read', { owner: ship.owner });
  const shipTo = ship?.stateCode == null ? null : { name: ship.name, address: ship.address, stateCode: ship.stateCode };
  const service = await unstockedItems(ctx, lines.map((l) => l.itemId));
  return { ...d, shipTo, handedOver: ship?.handedOver === true, invoiceSameDay: ctx.settings.get(INVOICE_LAG_DAYS) === 0, status: d.status as Status, courier: (await couriersOf(ctx, [id])).get(id) ?? null, partyName: await partyName(ctx, d.partyId), approvedBy: await approvedBy(ctx, d.overrideVersion, [d.orderId]),
    waitingApproval: d.status === 'draft' && await awaitingAsIs(ctx, deliveryOverride, id),
    swaps: await swapsShown(ctx, lines.map((l) => l.id)),
    gstNote: d.status !== 'draft' ? null : await pricedLines(ctx, d.businessDate, lines).then(() => null, (e: unknown) => {
      if (e instanceof AppError && e.code === 'no_gst_rate') return e.message;
      throw e;
    }),
    lines: await numberedBatches(ctx, (await labelled(ctx, await swapped(ctx, lines))).map(({ picks, ...l }) => ({ ...l, ...picksOf(picks),
      qtyToInvoice: left.get(l.id) ?? '0', stocked: !service.has(l.itemId) }))) };
}

/** How much of each posted delivery line is still to invoice (auditor-3 on #285), worked out on read: what went, less
 * what came back and what posted invoices billed (returnedOf counts both). A draft has nothing to invoice yet. */
async function leftToInvoice(ctx: Ctx, lines: readonly { id: string; qty: string; picks: unknown }[], posted: boolean,
  known?: Awaited<ReturnType<typeof returnedOf>>): Promise<Map<string, Quantity>> {
  const gone = !posted ? new Map<string, never>() : known ?? await returnedOf(ctx, lines);
  return new Map(lines.map((l) => [l.id, posted ? roundQty(dec(l.qty).minus(dec(gone.get(l.id)?.qty ?? '0')), 3) : roundQty(dec('0'), 3)]));
}

/** A draft written whole: a new one (`id` null), or one rewritten, its lines replaced and any override approved for the
 * old one stale, to ask again. Answers its id. */
async function drafted(ctx: Ctx, id: string | null, input: In<typeof createDelivery>): Promise<string> {
  const order = await orderFor(ctx, input.orderId);
  checkDate(input.businessDate, today(), { date: order.businessDate, what: 'order' });
  // Only a job's own bill delivers from a service bay (ADR-011 §6).
  await checkPlace(ctx, input.locationId, { sellable: true, bay: order.source === 'job' });
  const lines = await checkedLines(ctx, order.id, input.lines);
  const tx = salesTx(ctx);
  const head = { orderId: order.id, partyId: order.partyId, owner: order.owner, locationId: input.locationId, businessDate: input.businessDate,
    notes: input.notes };
  if (id !== null) {
    await tx.update(deliveries).set({ ...head, overrideVersion: null, overrideAfter: null }).where(eq(deliveries.id, id));
    await tx.delete(deliveryLines).where(eq(deliveryLines.deliveryId, id));
  }
  const deliveryId = id ?? (await insertOne(tx.insert(deliveries).values(head).returning({ id: deliveries.id }))).id;
  await tx.insert(deliveryLines).values(lines.map((l) => ({ ...l, deliveryId })));
  return deliveryId;
}

/** POST /sales/deliveries (deliveries:write): a draft against a confirmed order, from a place. */
export async function addDelivery(ctx: Ctx, input: In<typeof createDelivery>): Promise<Out<typeof createDelivery>> {
  return { id: await drafted(ctx, null, input) };
}

/** PUT /sales/deliveries/:id (deliveries:write): a draft, rewritten whole. */
export async function changeDelivery(ctx: Ctx, { id, ...input }: In<typeof updateDelivery>): Promise<Out<typeof updateDelivery>> {
  const now = await deliveryOf(ctx, id, 'deliveries:write', true);
  if (now.status !== 'draft') throw wrongStatus('delivery', now.status);
  await drafted(ctx, id, input);
  return {};
}

/** DELETE /sales/deliveries/:id (deliveries:write): a draft only; it never had a number. */
export async function dropDelivery(ctx: Ctx, { id }: In<typeof deleteDelivery>): Promise<Out<typeof deleteDelivery>> {
  const now = await deliveryOf(ctx, id, 'deliveries:write', true);
  if (now.status !== 'draft') throw wrongStatus('delivery', now.status);
  // A pending override request goes with it, superseded (the architect on RAD-114).
  await withdrawPending(ctx, deliveryOverride, id);
  await salesTx(ctx).delete(deliveries).where(eq(deliveries.id, id));
  return {};
}

/** PUT /sales/deliveries/:id/courier (deliveries:write), RAD-244. The delivery is locked, so a save and a cancel take turns. */
export async function saveDeliveryCourier(ctx: Ctx, { id, courier }: In<typeof setDeliveryCourier>): Promise<Out<typeof setDeliveryCourier>> {
  const now = await deliveryOf(ctx, id, 'deliveries:write', true);
  if (now.status === 'cancelled') throw wrongStatus('delivery', now.status);
  // D-058: only a posted delivery has arrived, on a day from its own to today.
  const on = courier?.deliveredOn;
  if (on != null) {
    if (now.status !== 'posted') throw wrongStatus('delivery', now.status);
    const refused = (code: 'date_in_future' | 'date_before_source', message: string) =>
      new AppError(code, message, [{ path: ['deliveredOn'], code, message }]);
    if (on > today()) throw refused('date_in_future', 'It can’t have been delivered after today');
    if (on < now.businessDate) throw refused('date_before_source', 'It can’t have been delivered before the delivery’s date');
  }
  const tx = salesTx(ctx);
  if (courier === null) {
    await tx.delete(deliveryCouriers).where(eq(deliveryCouriers.deliveryId, id));
  } else {
    const set = { courier: courier.name, trackingNumber: courier.trackingNumber, deliveredOn: courier.deliveredOn };
    await tx.insert(deliveryCouriers).values({ deliveryId: id, ...set }).onConflictDoUpdate({ target: deliveryCouriers.deliveryId, set });
  }
  return {};
}

/** POST /sales/deliveries/:id/override (deliveries:write): asks someone holding sales:override to approve the draft's
 * credit issues. */
export async function askDeliveryOverride(ctx: Ctx, { id }: In<typeof requestDeliveryOverride>): Promise<Out<typeof requestDeliveryOverride>> {
  const now = await deliveryOf(ctx, id, 'deliveries:write', true);
  if (now.status !== 'draft') throw wrongStatus('delivery', now.status);
  return requestApproval(ctx, deliveryOverride, id);
}

/**
 * POST /sales/deliveries/:id/post (deliveries:write). In ADR-006 §1's order: the period lock, the delivery, its order,
 * then the stock engine's positions, batches and units; the entry and the number last, once every check has passed.
 */
export function postDeliveryNow(ctx: Ctx, { id }: In<typeof postDelivery>): Promise<Out<typeof postDelivery>> {
  return postDeliveryFor(ctx, id);
}

/** A held quick bill's delivery, posted as it's completed (RAD-115), reached by no route: its order's approved override
 * covers its check (checkDelivery's `through`). Its own function, since a route passes its service a third argument. */
export function postDeliveryThrough(ctx: Ctx, id: string, through: ApprovedThrough): Promise<Out<typeof postDelivery>> {
  return postDeliveryFor(ctx, id, through);
}

async function postDeliveryFor(ctx: Ctx, id: string, through?: ApprovedThrough): Promise<Out<typeof postDelivery>> {
  const tx = salesTx(ctx);
  // Its date first, unlocked, for the period lock; then the delivery, locked, still on that date: a change committed in
  // between could have moved it to a period not held (auditor-2 on #247).
  const held = (await deliveryOf(ctx, id, 'deliveries:write')).businessDate;
  await holdPeriod(ctx, held);
  const d = await deliveryOf(ctx, id, 'deliveries:write', true);
  if (d.status !== 'draft') throw wrongStatus('delivery', d.status, 'posted');
  if (d.businessDate !== held) throw new AppError('version_changed', 'This delivery changed while it was being posted: post it again');
  const order = await orderFor(ctx, d.orderId, true);
  checkDate(d.businessDate, today(), { date: order.businessDate, what: 'order' });
  await checkPlace(ctx, d.locationId, { sellable: true, bay: order.source === 'job' });
  const lines = await deliveryLinesOf(ctx, id);
  // The documents step's last: the lines' live bookings, before the party and the units (the architect on RAD-117).
  const booked = await lockLiveBookings(ctx, lines.map((l) => l.orderLineId));
  const done = await linesDone(ctx, lines.map((l) => ({ orderLineId: l.orderLineId, qty: l.qty })));
  // What's left of the order is read again under its lock: another delivery may have posted since this was drafted.
  await checkedLines(ctx, d.orderId, lines.map((l) => ({ orderLineId: l.orderLineId, qty: q(l.qty), ...picksOf(l.picks) })));
  // ADR-006 §1's step 3: the party, after the documents, so two sales to it take turns at the credit check (ADR-007 §9).
  await holdParty(ctx, d.partyId);
  await checkDelivery(ctx, d, lines, through);
  const priced = await pricedLines(ctx, d.businessDate, lines);
  // The lines it finishes end their holds, whatever serial leaves (RC-122): the stock engine releases them.
  // A service line (a non-stocked item, ADR-011 §6) moves no stock: it's left out of the posting, and each line's movement is found by its line.
  const service = await unstockedItems(ctx, lines.map((l) => l.itemId));
  const stocked = lines.filter((l) => !service.has(l.itemId));
  const moved = await postStock(ctx, { sourceTable: 'deliveries', sourceId: id, businessDate: d.businessDate, endingPromisesOf: done,
    outs: stocked.map((l) => {
      const picks = picksOf(l.picks);
      return { itemId: l.itemId, locationId: d.locationId, sourceLineId: l.id, qty: q(l.qty), delivery: true, orderLineId: l.orderLineId,
        batches: picks.batches, units: picks.serials.map((serialNo) => ({ serialNo })) };
    }) });
  // The lines' figures first: once the delivery is posted, its lines are fixed (guard_document_line).
  const valueOf = new Map(stocked.map((l, n) => [l.id, moved[n]?.value]));
  for (const [i, l] of lines.entries()) {
    await tx.update(deliveryLines).set({ value: valueOf.get(l.id) ?? '0', taxable: priced[i]?.taxable ?? '0', gst: priced[i]?.gst ?? '0' })
      .where(eq(deliveryLines.id, l.id));
  }
  const stock: JournalLine[] = moved.filter((m) => dec(m.value).gt(0))
    .map((m) => ({ account: { system: 'stock' }, itemId: m.itemId, locationId: m.locationId, credit: m.value }));
  const cost = roundMoney(moved.reduce((s, m) => s.plus(dec(m.value)), dec('0')));
  // Goods of no value post no entry: an entry has two lines or more.
  const entry = stock.length === 0 ? null : await postEntry(ctx, { kind: 'delivery', businessDate: d.businessDate,
    source: { table: 'deliveries', id }, lines: [{ account: { system: 'gdni' }, debit: cost }, ...stock] });
  const number = await nextNumber(ctx, DELIVERY_SERIES, d.businessDate);
  await tx.update(deliveries).set({ status: 'posted', number, postedEntryId: entry?.id ?? null }).where(eq(deliveries.id, id));
  await bookingsDelivered(ctx, booked, done, lines.map((l) => ({ orderLineId: l.orderLineId, serials: picksOf(l.picks).serials })));
  // Every line gone: the order is closed (ADR-007 §1).
  if ((await orderDelivered(ctx, order.id)).all) await tx.update(salesOrders).set({ status: 'closed' }).where(eq(salesOrders.id, order.id));
  return { number };
}

/** GET /sales/deliveries/to-invoice (sales:read): posted deliveries with something still to invoice, oldest first
 * (ADR-007 §4), each with what's left at selling value with GST: its lines less what came back and what's invoiced. */
export async function listToInvoicePage(ctx: Ctx, input: In<typeof listToInvoice>): Promise<Out<typeof listToInvoice>> {
  const key = cursorOf(TO_INVOICE_KEY, input.after);
  const rows = await salesTx(ctx).select({ id: deliveries.id, number: deliveries.number, partyId: deliveries.partyId,
    businessDate: deliveries.businessDate }).from(deliveries).where(and(
    eq(deliveries.status, 'posted'),
    stillToInvoice(ctx),
    input.filter.partyId === undefined ? undefined : eq(deliveries.partyId, input.filter.partyId),
    await listFilterOf(ctx, { number: deliveries.number, partyId: deliveries.partyId, date: deliveries.businessDate }, input.filter),
    listScope(ctx, 'sales:read', deliveries.owner),
    after([deliveries.businessDate, deliveries.id], key && [key.date, key.id], 'asc'),
  )).orderBy(asc(deliveries.businessDate), asc(deliveries.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ date: r.businessDate, id: r.id }));
  const lines = page.length === 0 ? [] : await swapped(ctx, await salesTx(ctx).select({ id: deliveryLines.id, deliveryId: deliveryLines.deliveryId,
    lineNo: deliveryLines.lineNo, itemId: deliveryLines.itemId, qty: deliveryLines.qty, taxable: deliveryLines.taxable,
    gst: deliveryLines.gst, picks: deliveryLines.picks, orderLineNo: salesOrderLines.lineNo }).from(deliveryLines)
    .innerJoin(salesOrderLines, eq(salesOrderLines.id, deliveryLines.orderLineId))
    .where(inArray(deliveryLines.deliveryId, page.map((p) => p.id))).orderBy(asc(deliveryLines.lineNo)));
  const back = await returnedOf(ctx, lines);
  const left = new Map<string, ReturnType<typeof dec>>();
  for (const l of lines) {
    const b = back.get(l.id);
    const more = dec(l.taxable ?? '0').plus(dec(l.gst ?? '0')).minus(dec(b?.taxable ?? '0')).minus(dec(b?.gst ?? '0'));
    left.set(l.deliveryId, (left.get(l.deliveryId) ?? dec('0')).plus(more));
  }
  const names = await partyNames(ctx, page.map((r) => r.partyId));
  // Each line still to invoice, by quantity, with its item (auditor-3 on #285).
  const qtyLeft = await leftToInvoice(ctx, lines, true, back);
  const open = (await labelled(ctx, lines)).filter((l) => dec(qtyLeft.get(l.id) ?? '0').gt(0));
  return {
    items: page.map((r) => ({ ...r, number: r.number ?? '', partyName: names.get(r.partyId) ?? '', toInvoice: roundMoney(left.get(r.id) ?? dec('0')),
        lines: open.filter((l) => l.deliveryId === r.id).map((l) => ({ id: l.id, lineNo: l.lineNo, orderLineNo: l.orderLineNo, itemId: l.itemId, sku: l.sku, name: l.name,
          qtyToInvoice: qtyLeft.get(l.id) ?? '0' })) })),
    next,
  };
}

