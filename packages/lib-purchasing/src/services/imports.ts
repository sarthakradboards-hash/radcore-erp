// Import shipments (RAD-278, D-001 slice 3): which goods receipts came in one, and what it cost to bring them. Reading a
// shipment shares those costs over the goods kept. Nothing is posted and no stock value changes.
import {
  after, goodsReceiptLines, goodsReceipts, importShipmentCosts, importShipmentReceipts, importShipments, purchaseOrders, purchasingTx,
} from '@radcore/db/purchasing';
import { dec, roundMoney, type Decimal, type In, type Out } from '@radcore/lib-common';
import { AppError, cursorOf, DATED_PAGE_KEY, insertOne, listScope, pageRows, refuseStale, rowOf, today, type Ctx } from '@radcore/lib-platform';
import { itemLabels } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import type { createImportShipment, getImportShipment, listImportShipments, updateImportShipment, deleteImportShipment } from '../contract.ts';
import { at, labelOf, needCost, pageKey, sumOf, zero } from './shared.ts';
import { supplierNames } from './suppliers.ts';

type Input = In<typeof createImportShipment>;

/** `amount` shared in proportion to `by`, to the paisa: rounding the running total makes the shares add up exactly. */
export function shareOut(amount: Decimal, by: readonly Decimal[]): Decimal[] {
  const total = by.reduce((s, x) => s.plus(x), zero());
  let run = zero();
  let given = zero();
  return by.map((x) => {
    run = run.plus(x);
    const upTo = total.isZero() ? zero() : dec(roundMoney(amount.times(run).div(total)));
    const share = upTo.minus(given);
    given = upTo;
    return share;
  });
}

const refuse = (code: string, message: string, path: (string | number)[]) => new AppError(code, message, [{ path, code, message }]);

async function shipmentOf(ctx: Ctx, id: string, key: string, forUpdate = false) {
  const row = await rowOf(purchasingTx(ctx).select().from(importShipments).where(eq(importShipments.id, id)).limit(1), forUpdate,
    'There is no such shipment');
  ctx.see(key, { owner: row.createdBy });
  return row;
}

/** Each receipt is a posted one of an overseas order, in the principal's scope, and in no other shipment. */
async function check(ctx: Ctx, input: Input, except?: string): Promise<void> {
  needCost(ctx, 'enter a shipment’s costs');
  if (input.businessDate > today()) throw refuse('date_in_future', 'A shipment can’t be dated after today', ['businessDate']);
  input.costs.forEach((c, n) => {
    if (!dec(c.amount).gt(0)) throw refuse('amount_not_positive', 'Enter an amount above 0', ['costs', n, 'amount']);
  });
  // Locked, so two shipments saved at once can't both take a receipt.
  const rows = await purchasingTx(ctx).select().from(goodsReceipts).where(inArray(goodsReceipts.id, [...input.receiptIds]))
    .orderBy(asc(goodsReceipts.id)).for('update');
  const orders = await purchasingTx(ctx).select({ id: purchaseOrders.id, currency: purchaseOrders.currency }).from(purchaseOrders)
    .where(inArray(purchaseOrders.id, rows.map((r) => r.orderId)));
  const taken = new Set((await purchasingTx(ctx).select({ receiptId: importShipmentReceipts.receiptId }).from(importShipmentReceipts)
    .where(and(inArray(importShipmentReceipts.receiptId, [...input.receiptIds]),
      except === undefined ? undefined : ne(importShipmentReceipts.shipmentId, except)))).map((r) => r.receiptId));
  const seen = new Set<string>();
  for (const [n, id] of input.receiptIds.entries()) {
    const path = ['receiptIds', n];
    const r = rows.find((x) => x.id === id);
    if (r === undefined) throw refuse('unknown_receipt', 'There is no such goods receipt', path);
    try { ctx.see('purchasing:read', { owner: r.createdBy }); } catch (e) { at(path)(e); }
    if (seen.has(id)) throw refuse('receipt_twice', 'That goods receipt is named twice', path);
    seen.add(id);
    if (r.status === 'cancelled') throw refuse('receipt_cancelled', `${r.number} was cancelled: remove it`, path);
    if (r.status !== 'posted') throw refuse('receipt_not_posted', 'Post that goods receipt first', path);
    if (orders.find((o) => o.id === r.orderId)?.currency == null) throw refuse('not_imported', `${r.number}: its order is in rupees, so it wasn’t imported`, path);
    if (taken.has(id)) throw refuse('receipt_in_shipment', `${r.number} is already in another shipment`, path);
  }
}

const header = (i: Input) => ({ businessDate: i.businessDate, reference: i.reference, notes: i.notes });

async function write(ctx: Ctx, shipmentId: string, input: Input): Promise<void> {
  await purchasingTx(ctx).insert(importShipmentReceipts).values(input.receiptIds.map((receiptId) => ({ shipmentId, receiptId })));
  if (input.costs.length > 0) {
    await purchasingTx(ctx).insert(importShipmentCosts).values(input.costs.map((c, i) => ({ shipmentId, lineNo: i + 1, ...c })));
  }
}

export async function addShipment(ctx: Ctx, input: Input): Promise<Out<typeof createImportShipment>> {
  await check(ctx, input);
  const row = await insertOne(purchasingTx(ctx).insert(importShipments).values(header(input)).returning({ id: importShipments.id }));
  await write(ctx, row.id, input);
  return { id: row.id };
}

export async function changeShipment(ctx: Ctx, input: In<typeof updateImportShipment>): Promise<Out<typeof updateImportShipment>> {
  const was = await shipmentOf(ctx, input.id, 'bills:write', true);
  refuseStale(input.version, was.updatedAt);
  await check(ctx, input, input.id);
  const now = await insertOne(purchasingTx(ctx).update(importShipments).set(header(input)).where(eq(importShipments.id, input.id))
    .returning({ updatedAt: importShipments.updatedAt }));
  await purchasingTx(ctx).delete(importShipmentReceipts).where(eq(importShipmentReceipts.shipmentId, input.id));
  await purchasingTx(ctx).delete(importShipmentCosts).where(eq(importShipmentCosts.shipmentId, input.id));
  await write(ctx, input.id, input);
  return { version: now.updatedAt.toISOString() };
}

/** Nothing is posted from a shipment, so a wrong one is deleted; its receipts and costs go with it. */
export async function dropShipment(ctx: Ctx, { id }: In<typeof deleteImportShipment>): Promise<Out<typeof deleteImportShipment>> {
  await shipmentOf(ctx, id, 'bills:write', true);
  await purchasingTx(ctx).delete(importShipments).where(eq(importShipments.id, id));
  return {};
}

export async function listShipmentsPage(ctx: Ctx, input: In<typeof listImportShipments>): Promise<Out<typeof listImportShipments>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await purchasingTx(ctx).select({ id: importShipments.id, businessDate: importShipments.businessDate,
    reference: importShipments.reference, createdAt: importShipments.createdAt }).from(importShipments)
    .where(and(listScope(ctx, 'purchasing:read', importShipments.createdBy),
      after([importShipments.businessDate, importShipments.createdAt, importShipments.id], key && [key.date, key.at, key.id], 'desc')))
    .orderBy(desc(importShipments.businessDate), desc(importShipments.createdAt), desc(importShipments.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, pageKey);
  return { items: page.map(({ id, businessDate, reference }) => ({ id, businessDate, reference })), next };
}

export async function getShipmentById(ctx: Ctx, { id }: In<typeof getImportShipment>): Promise<Out<typeof getImportShipment>> {
  const s = await shipmentOf(ctx, id, 'purchasing:read');
  const receipts = await purchasingTx(ctx).select({ id: goodsReceipts.id, number: goodsReceipts.number, partyId: goodsReceipts.partyId,
    status: goodsReceipts.status, owner: goodsReceipts.createdBy }).from(importShipmentReceipts)
    .innerJoin(goodsReceipts, eq(goodsReceipts.id, importShipmentReceipts.receiptId))
    .where(eq(importShipmentReceipts.shipmentId, id)).orderBy(asc(goodsReceipts.number));
  // Leaving one out would change every share, so a receipt outside the scope refuses the shipment.
  for (const r of receipts) ctx.see('purchasing:read', { owner: r.owner });
  const costs = await purchasingTx(ctx).select().from(importShipmentCosts).where(eq(importShipmentCosts.shipmentId, id))
    .orderBy(asc(importShipmentCosts.lineNo));
  // Only what was kept carries the costs; a receipt cancelled since carries none.
  const posted = receipts.filter((r) => r.status === 'posted').map((r) => r.id);
  const lines = (posted.length === 0 ? [] : await purchasingTx(ctx).select().from(goodsReceiptLines)
    .where(inArray(goodsReceiptLines.receiptId, posted)).orderBy(asc(goodsReceiptLines.receiptId), asc(goodsReceiptLines.lineNo)))
    .filter((l) => dec(l.accepted ?? '0').gt(0));
  const items = await itemLabels(ctx, lines.map((l) => l.itemId));
  const weights = lines.map((l) => {
    const one = items.get(l.itemId)?.weightKg;
    return one == null ? null : dec(one).times(dec(l.accepted ?? '0'));
  });
  const withoutWeight = [...new Set(lines.filter((_, i) => weights[i] === null).map((l) => items.get(l.itemId)?.name ?? ''))];
  const totalOf = (freight: boolean) => sumOf(costs.filter((c) => (c.kind === 'freight') === freight).map((c) => c.amount));
  const values = lines.map((l) => dec(l.acceptedValue ?? '0'));
  // No share where there is nothing to share by: a missing weight, or goods with no value.
  // With no freight to share, a missing weight holds nothing back.
  const unweighed = totalOf(true).isZero() ? [] : withoutWeight;
  const freight = unweighed.length === 0 ? shareOut(totalOf(true), weights.map((w) => w ?? zero())) : null;
  const others = totalOf(false).isZero() || values.some((v) => v.gt(0)) ? shareOut(totalOf(false), values) : null;
  const names = await supplierNames(ctx, receipts.map((r) => r.partyId));
  const numbers = new Map(receipts.map((r) => [r.id, r.number]));
  return {
    id: s.id, version: s.updatedAt.toISOString(), businessDate: s.businessDate, reference: s.reference, notes: s.notes,
    receipts: receipts.map((r) => ({ id: r.id, number: r.number, status: r.status, supplierName: names.get(r.partyId) ?? '' })),
    costs: costs.map((c) => ({ kind: c.kind as Input['costs'][number]['kind'], amount: roundMoney(c.amount), note: c.note })),
    lines: lines.map((l, i) => {
      const [f, o, value] = [freight?.[i] ?? null, others?.[i] ?? null, values[i] ?? zero()];
      return {
        receiptNumber: numbers.get(l.receiptId) ?? null, ...labelOf(items.get(l.itemId)), qty: dec(l.accepted ?? '0').toFixed(),
        weight: weights[i]?.toFixed() ?? null, value: roundMoney(value), freight: f === null ? null : roundMoney(f),
        others: o === null ? null : roundMoney(o),
        each: f === null || o === null ? null : roundMoney(value.plus(f).plus(o).div(dec(l.accepted ?? '1'))),
      };
    }),
    withoutWeight: unweighed,
  };
}
