// Delivery returns (M3-08, RAD-112; ADR-006 §4, §4a, §6, F5's variant; RC-207): goods taken back before they're
// invoiced, all or part of a posted delivery's lines, into a place. Each line names which of the batches it left with
// come back, and which serials. Posting puts each line back at its share of the value it went out at, the last return
// of a line clearing what's left of it exactly, each unit with its `delivery_returned` event; it releases the same from
// Goods Delivered Not Invoiced (entry `delivery_return`: Dr Stock in Hand by item and place, Cr GDNI), and draws its
// number (DR) last. Its share of the line's selling value leaves the party's delivered-not-invoiced with it.
import { after, deliveries, deliveryLines, deliveryReturnLines, deliveryReturns, salesOrders, salesTx } from '@radcore/db/sales';
import { listFilterOf, holdPeriod, postEntry, type JournalLine } from '@radcore/lib-accounts';
import { asQuantity, dec, type In, type Out, quantityString, roundMoney, roundRate } from '@radcore/lib-common';
import {
  AppError, type Ctx, cursorOf, DATED_PAGE_KEY, defineSeries, insertOne, listScope, nextNumber, rowOf, today, wrongStatus,
} from '@radcore/lib-platform';
import { checkPlace, checkQuantity, postStock, refuseUnstocked } from '@radcore/lib-stock';
import { and, asc, desc, eq } from 'drizzle-orm';
import { datedPage, partyName } from './party-names.ts';
import type {
  createDeliveryReturn, deleteDeliveryReturn, getDeliveryReturn, listDeliveryReturns, postDeliveryReturn, updateDeliveryReturn,
} from '../contract.ts';
import { freedOn, orderDelivered, picksOf, returnedOf } from './delivered.ts';
import { swapped } from './swapped.ts';
import { bookingsReturned, lockLiveBookings } from './booking-holds.ts';
import { checkDate, checkFreed, shareOf } from './document-rules.ts';
import { atPath, checkConditions, checkStillOut, labelled, numberedBatches, unitsBack } from './document-lines.ts';

type LineIn = In<typeof createDeliveryReturn>['lines'][number];
type Status = 'draft' | 'posted' | 'cancelled';

/** Delivery returns' numbers (ADR-007 §3): DR/26-27/00001, drawn when a return posts. */
export const DELIVERY_RETURN_SERIES = defineSeries('sales.delivery_return', 'DR', { digits: 5, label: 'Delivery returns' });

const header = { id: deliveryReturns.id, number: deliveryReturns.number, deliveryId: deliveryReturns.deliveryId,
  partyId: deliveryReturns.partyId, locationId: deliveryReturns.locationId, businessDate: deliveryReturns.businessDate,
  status: deliveryReturns.status, notes: deliveryReturns.notes, reason: deliveryReturns.reason };
const q = (s: string) => quantityString().parse(s);
const notOnSource = (path: (string | number)[], message: string) =>
  new AppError('not_on_source', 'That didn’t go on this delivery', [{ path, code: 'not_on_source', message }]);

/** The return, locked when it's to be written, within the principal's scope for `permission` (else not_found). */
export async function returnOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(salesTx(ctx).select({ ...header, owner: deliveryReturns.owner }).from(deliveryReturns).where(eq(deliveryReturns.id, id)), forUpdate, 'There is no such return');
  // Its delivery's owner's, whoever made it (ADR-007 §1).
  ctx.see(permission, { owner: row.owner });
  return row;
}

/** The delivery goods come back from: one the principal may see (sales:read), and posted. Locked as a return posts, so
 * two returns of one delivery take turns over what's left of it. */
async function deliveryFor(ctx: Ctx, deliveryId: string, forUpdate = false) {
  const sel = salesTx(ctx).select({ id: deliveries.id, orderId: deliveries.orderId, partyId: deliveries.partyId,
    businessDate: deliveries.businessDate, status: deliveries.status, owner: deliveries.owner }).from(deliveries)
    .where(eq(deliveries.id, deliveryId));
  const [d] = forUpdate ? await sel.for('update') : await sel;
  if (d === undefined) {
    throw new AppError('not_found', 'There is no such delivery', [{ path: ['deliveryId'], code: 'unknown', message: 'Choose a delivery' }]);
  }
  ctx.see('sales:read', { owner: d.owner });
  if (d.status !== 'posted') throw new AppError('wrong_status', `This delivery is ${d.status}: only a posted delivery’s goods come back`);
  return d;
}

/**
 * A return's lines against its delivery: each names one of its lines, in a quantity its item's unit allows and no more
 * than is still out (`over_quantity`), from the batches the line left with, each no more than it sent out less what
 * has come back, and serials the line took and that haven't come back (`not_on_source`). Answers each line with what
 * it went out at and what earlier returns took, for its share.
 */
async function checkedLines(ctx: Ctx, deliveryId: string, lines: readonly LineIn[]) {
  const sent = new Map((await swapped(ctx, await salesTx(ctx).select({ id: deliveryLines.id, itemId: deliveryLines.itemId,
    qty: deliveryLines.qty, picks: deliveryLines.picks, value: deliveryLines.value, taxable: deliveryLines.taxable, gst: deliveryLines.gst })
    .from(deliveryLines).where(eq(deliveryLines.deliveryId, deliveryId)))).map((l) => [l.id, l]));
  const back = await returnedOf(ctx, [...sent.values()]);
  const seen = new Set<string>();
  const rows = [];
  for (const [n, l] of lines.entries()) {
    const line = sent.get(l.deliveryLineId);
    if (line === undefined || seen.has(line.id)) {
      throw notOnSource(['lines', n, 'deliveryLineId'], line === undefined ? 'Choose one of the delivery’s lines' : 'Name each line once');
    }
    seen.add(line.id);
    await checkQuantity(ctx, line.itemId, l.qty).catch(atPath(['lines', n, 'qty']));
    const was = back.get(line.id);
    if (was === undefined) throw new Error(`delivery line ${line.id} has no answer`);
    const out = dec(line.qty).minus(dec(was.qty));
    if (dec(l.qty).gt(out)) {
      throw new AppError('over_quantity', 'That’s more than is still out on this delivery',
        [{ path: ['lines', n, 'qty'], code: 'over_quantity', message: `${asQuantity(out)} still out` }]);
    }
    checkStillOut(l, picksOf(line.picks), was, n, 'is still out', notOnSource);
    checkConditions(l.serials, l.conditions, n);
    rows.push({ lineNo: n + 1, deliveryLineId: line.id, itemId: line.itemId, qty: l.qty, picks: { batches: l.batches, serials: l.serials, conditions: l.conditions ?? [] },
      sent: line, was });
  }
  return rows;
}

/** GET /sales/delivery-returns (sales:read): newest first, a page at a time, the principal's own when that's their scope. */
export async function listDeliveryReturnsPage(ctx: Ctx, input: In<typeof listDeliveryReturns>): Promise<Out<typeof listDeliveryReturns>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await salesTx(ctx).select({ ...header, createdAt: deliveryReturns.createdAt }).from(deliveryReturns).where(and(
    input.filter.status === undefined ? undefined : eq(deliveryReturns.status, input.filter.status),
    input.filter.deliveryId === undefined ? undefined : eq(deliveryReturns.deliveryId, input.filter.deliveryId),
    input.filter.partyId === undefined ? undefined : eq(deliveryReturns.partyId, input.filter.partyId),
    await listFilterOf(ctx, { number: deliveryReturns.number, partyId: deliveryReturns.partyId, date: deliveryReturns.businessDate }, input.filter),
    listScope(ctx, 'sales:read', deliveryReturns.owner),
    after([deliveryReturns.businessDate, deliveryReturns.createdAt, deliveryReturns.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(deliveryReturns.businessDate), desc(deliveryReturns.createdAt), desc(deliveryReturns.id)).limit(input.limit + 1);
  const { items, next } = await datedPage(ctx, rows, input.limit);
  return { items: items.map((r) => ({ ...r, status: r.status as Status })), next };
}

/** GET /sales/delivery-returns/:id (sales:read). */
export async function getDeliveryReturnById(ctx: Ctx, { id }: In<typeof getDeliveryReturn>): Promise<Out<typeof getDeliveryReturn>> {
  // The maker goes too, and the contract's answer leaves it out.
  const r = await returnOf(ctx, id, 'sales:read');
  const lines = await salesTx(ctx).select({ id: deliveryReturnLines.id, lineNo: deliveryReturnLines.lineNo,
    deliveryLineId: deliveryReturnLines.deliveryLineId, itemId: deliveryReturnLines.itemId, qty: deliveryReturnLines.qty,
    picks: deliveryReturnLines.picks, value: deliveryReturnLines.value, taxable: deliveryReturnLines.taxable, gst: deliveryReturnLines.gst })
    .from(deliveryReturnLines).where(eq(deliveryReturnLines.returnId, id)).orderBy(asc(deliveryReturnLines.lineNo));
  return { ...r, status: r.status as Status, partyName: await partyName(ctx, r.partyId),
    lines: await numberedBatches(ctx, (await labelled(ctx, lines)).map(({ picks, ...l }) => ({ ...l, ...picksOf(picks), conditions: picksOf(picks).conditions ?? [] }))) };
}


/** A draft written whole: a new one (`id` null), or one rewritten, its lines replaced. Answers its id. */
async function drafted(ctx: Ctx, id: string | null, input: In<typeof createDeliveryReturn>): Promise<string> {
  const d = await deliveryFor(ctx, input.deliveryId);
  checkDate(input.businessDate, today(), { date: d.businessDate, what: 'delivery' });
  const lines = await checkedLines(ctx, d.id, input.lines);
  checkFreed(input.businessDate, await freedOn(ctx, lines.map((l) => l.deliveryLineId)));
  // A returned vehicle is held for inspection: with any serialised line, the place is a rejects one (D-036).
  await checkPlace(ctx, input.locationId, { rejects: lines.some((l) => l.picks.serials.length > 0) });
  await refuseUnstocked(ctx, lines); // a service line moves no stock, so it can't come back
  const tx = salesTx(ctx);
  const head = { deliveryId: d.id, partyId: d.partyId, owner: d.owner, locationId: input.locationId, businessDate: input.businessDate, reason: input.reason, notes: input.notes };
  if (id !== null) {
    await tx.update(deliveryReturns).set(head).where(eq(deliveryReturns.id, id));
    await tx.delete(deliveryReturnLines).where(eq(deliveryReturnLines.returnId, id));
  }
  const returnId = id ?? (await insertOne(tx.insert(deliveryReturns).values(head).returning({ id: deliveryReturns.id }))).id;
  await tx.insert(deliveryReturnLines).values(lines.map((l) => ({ lineNo: l.lineNo, deliveryLineId: l.deliveryLineId, itemId: l.itemId, qty: l.qty,
    picks: l.picks, returnId })));
  return returnId;
}

/** POST /sales/delivery-returns (deliveries:write): a draft against a posted delivery, into a place. */
export async function addDeliveryReturn(ctx: Ctx, input: In<typeof createDeliveryReturn>): Promise<Out<typeof createDeliveryReturn>> {
  return { id: await drafted(ctx, null, input) };
}

/** PUT /sales/delivery-returns/:id (deliveries:write): a draft, rewritten whole. */
export async function changeDeliveryReturn(ctx: Ctx, { id, ...input }: In<typeof updateDeliveryReturn>): Promise<Out<typeof updateDeliveryReturn>> {
  const now = await returnOf(ctx, id, 'deliveries:write', true);
  if (now.status !== 'draft') throw wrongStatus('return', now.status);
  await drafted(ctx, id, input);
  return {};
}

/** DELETE /sales/delivery-returns/:id (deliveries:write): a draft only. */
export async function dropDeliveryReturn(ctx: Ctx, { id }: In<typeof deleteDeliveryReturn>): Promise<Out<typeof deleteDeliveryReturn>> {
  const now = await returnOf(ctx, id, 'deliveries:write', true);
  if (now.status !== 'draft') throw wrongStatus('return', now.status);
  await salesTx(ctx).delete(deliveryReturns).where(eq(deliveryReturns.id, id));
  return {};
}

/**
 * POST /sales/delivery-returns/:id/post (deliveries:write). In ADR-006 §1's order: the period lock, the return, its
 * delivery, then the stock engine's; the entry and the number last.
 */
export async function postDeliveryReturnNow(ctx: Ctx, { id }: In<typeof postDeliveryReturn>): Promise<Out<typeof postDeliveryReturn>> {
  const tx = salesTx(ctx);
  // Its date first, unlocked, for the period lock; then the return, locked, still on that date (auditor-2 on #247).
  const held = (await returnOf(ctx, id, 'deliveries:write')).businessDate;
  await holdPeriod(ctx, held);
  const r = await returnOf(ctx, id, 'deliveries:write', true);
  if (r.status !== 'draft') throw wrongStatus('return', r.status, 'posted');
  if (r.businessDate !== held) throw new AppError('version_changed', 'This return changed while it was being posted: post it again');
  // A draft from before a reason was asked for (D-059).
  if (r.reason === null) throw new AppError('reason_required', 'Edit this return and say why the goods came back');
  const d = await deliveryFor(ctx, r.deliveryId, true);
  // Its order, locked after the delivery as a delivery's posting locks them, for reopening below.
  const [order] = await tx.select({ status: salesOrders.status, closeReason: salesOrders.closeReason, owner: salesOrders.createdBy })
    .from(salesOrders).where(eq(salesOrders.id, d.orderId)).for('update');
  if (order !== undefined) ctx.see('sales:read', { owner: order.owner });
  checkDate(r.businessDate, today(), { date: d.businessDate, what: 'delivery' });
  // Its lines' bookings, after the order and before the units (the architect on RAD-117).
  const sent = await tx.select({ id: deliveryLines.id, orderLineId: deliveryLines.orderLineId }).from(deliveryReturnLines)
    .innerJoin(deliveryLines, eq(deliveryLines.id, deliveryReturnLines.deliveryLineId)).where(eq(deliveryReturnLines.returnId, id));
  const bookings = await lockLiveBookings(ctx, sent.map((l) => l.orderLineId));
  const drafted = await tx.select({ id: deliveryReturnLines.id, deliveryLineId: deliveryReturnLines.deliveryLineId, qty: deliveryReturnLines.qty,
    picks: deliveryReturnLines.picks }).from(deliveryReturnLines).where(eq(deliveryReturnLines.returnId, id)).orderBy(asc(deliveryReturnLines.lineNo));
  // What's still out is read again under the delivery's lock: another return may have posted since this was drafted.
  const lines = await checkedLines(ctx, d.id, drafted.map((l) => ({ deliveryLineId: l.deliveryLineId, qty: q(l.qty), ...picksOf(l.picks) })));
  checkFreed(r.businessDate, await freedOn(ctx, lines.map((l) => l.deliveryLineId)));
  await checkPlace(ctx, r.locationId, { rejects: lines.some((l) => l.picks.serials.length > 0) });
  const shares = lines.map((l) => {
    const share = (total: string | null, took: string) => shareOf(total ?? '0', l.sent.qty, { qty: l.was.qty, share: took }, l.qty);
    return { value: share(l.sent.value, l.was.value), taxable: share(l.sent.taxable, l.was.taxable), gst: share(l.sent.gst, l.was.gst) };
  });
  const moved = await postStock(ctx, { sourceTable: 'delivery_returns', sourceId: id, businessDate: r.businessDate,
    ins: lines.map((l, i) => {
      const value = shares[i]?.value ?? roundMoney('0');
      return { itemId: l.itemId, locationId: r.locationId, sourceLineId: drafted[i]?.id ?? null, qty: q(l.qty), value,
        rate: roundRate(dec(value).div(dec(l.qty))), batches: l.picks.batches,
        units: unitsBack(l.picks.serials, l.picks.conditions), unitEvent: 'delivery_returned' as const };
    }) });
  await bookingsReturned(ctx, bookings, lines.map((l) => ({
    orderLineId: sent.find((x) => x.id === l.deliveryLineId)?.orderLineId ?? '', serials: l.picks.serials })));
  // The lines' figures first: once the return is posted, its lines are fixed (guard_document_line).
  for (const [i, l] of drafted.entries()) {
    const s = shares[i];
    // `value` is what left Goods Delivered Not Invoiced, the line's share: the next invoice and the books check take it
    // off the delivery's. What the goods came back into stock at is the movement's (D-105).
    await tx.update(deliveryReturnLines).set({ value: s?.value ?? '0', taxable: s?.taxable ?? '0', gst: s?.gst ?? '0' })
      .where(eq(deliveryReturnLines.id, l.id));
  }
  // A serialised unit comes back at its own cost, which a part-billed line's share by quantity may not be: Goods
  // Delivered Not Invoiced takes the share, and the difference goes to Cost of Goods Sold (D-105).
  // The goods' own movements; a revaluation of a place below zero is the engine's, in its own entry (F15).
  const stock: JournalLine[] = moved.filter((m) => m.direction === 'in' && dec(m.value).gt(0))
    .map((m) => ({ account: { system: 'stock' }, itemId: m.itemId, locationId: m.locationId, debit: m.value }));
  const value = roundMoney(shares.reduce((s, x) => s.plus(dec(x.value)), dec('0')));
  const over = dec(value).minus(stock.reduce((s, l) => s.plus(dec(l.debit ?? '0')), dec('0')));
  const cogs = { account: { system: 'cogs' } } as const;
  const booked: JournalLine[] = [...stock, ...(over.isZero() ? [] : [over.gt(0) ? { ...cogs, debit: roundMoney(over) } : { ...cogs, credit: roundMoney(over.negated()) }]),
    ...(dec(value).isZero() ? [] : [{ account: { system: 'gdni' }, credit: value } as const])];
  const entry = booked.length === 0 ? null : await postEntry(ctx, { kind: 'delivery_return', businessDate: r.businessDate,
    source: { table: 'delivery_returns', id }, lines: booked });
  const number = await nextNumber(ctx, DELIVERY_RETURN_SERIES, r.businessDate);
  await tx.update(deliveryReturns).set({ status: 'posted', number, postedEntryId: entry?.id ?? null }).where(eq(deliveryReturns.id, id));
  // A line back below what was ordered reopens an order its deliveries closed, so the goods can go again; one a person
  // closed short (with its reason) stays closed (ADR-007 §1).
  if (order?.status === 'closed' && order.closeReason === null && !(await orderDelivered(ctx, d.orderId)).all) {
    await tx.update(salesOrders).set({ status: 'confirmed' }).where(eq(salesOrders.id, d.orderId));
  }
  return { number };
}
