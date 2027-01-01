// Stock transfers (M4-06, RAD-141; ADR-008 §9, §12; ADR-006 §6, F13): goods from one location to another with a
// reason, posted at once through the engine, their entry one Stock in Hand line per location (ADR-006 §7). Never into a
// franchisee's place: stock for a franchise is sold (D-053). Undone by its mirror (RC-124). A transfer is its maker's
// (created_by) for record scope.
import { locations, stockTransferLines, stockTransfers, stockTx, unitEvents } from '@radcore/db/stock';
import { holdPeriod } from '@radcore/lib-accounts';
import { type In, type Out, type Quantity, quantityString, roundMoney, type UnitCondition } from '@radcore/lib-common';
import {
  AppError, type Ctx, defineSeries, insertOne, listScope, nextNumber, rowOf, withdrawPending, wrongStatus } from '@radcore/lib-platform';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type {
  cancelStockTransfer, createStockTransfer, deleteStockTransfer, getStockTransfer, listStockTransfers, requalifyStockTransfer,
} from '../contract.ts';
import { conditionBefore } from '../engine/undo.ts';
import { postUnitEvents } from '../engine/units.ts';
import { postStock } from '../engine/stock.ts';
import { batchNumbers, itemLabels } from './items.ts';
import {
  batchIdsOf, checkLines, datedPage, newestFirst, placeNames, placeOf, picksOf, shownBatches, skuName, stockFilter, type Place,
} from './moves-lines.ts';
import { moveEntry, notBefore, undoMoves } from './moves-post.ts';

type Status = 'draft' | 'posted' | 'cancelled';

/** Stock transfers' numbers (ADR-008 §3): ST/26-27/00001, drawn as one posts. */
export const TRANSFER_SERIES = defineSeries('stock.transfer', 'ST', { digits: 5, label: 'Stock transfers' });
const header = { id: stockTransfers.id, number: stockTransfers.number, fromId: stockTransfers.fromId, toId: stockTransfers.toId,
  businessDate: stockTransfers.businessDate, status: stockTransfers.status, reason: stockTransfers.reason, createdAt: stockTransfers.createdAt };

/** The transfer, locked when it's to be written, within the principal's scope for `permission` (else not_found). */
async function transferOf(ctx: Ctx, id: string, permission: string, forUpdate = false) {
  const row = await rowOf(stockTx(ctx).select().from(stockTransfers).where(eq(stockTransfers.id, id)), forUpdate, 'There is no such transfer');
  ctx.see(permission, { owner: row.createdBy });
  return row;
}

function notSame(from: Place, to: Place): void {
  if (from.id === to.id) {
    throw new AppError('transfer_same_location', 'A transfer must go to another location', [{ path: ['toId'], code: 'same_location', message: 'Pick a different location' }]);
  }
}

/** Stock reaches a franchisee by a sale (D-053); stock already in such a place may still be moved out. */
function notToFranchise(to: Place): void {
  if (to.kind === 'franchisee') {
    throw new AppError('sell_to_franchise', 'Stock for a franchise is sold to it, not transferred',
      [{ path: ['toId'], code: 'sell_to_franchise', message: 'Make a sale instead' }]);
  }
}

/**
 * Where a transfer may go (§9): never to the same place, never to or from a job work place (its own documents, §11),
 * and out of `rejected` only to another `rejected` place (the architect on RAD-141): through demo or in transit, rejects
 * would reach a selling shelf in two hops. Rejects leave only by a supplier return, M4-02's re-inspection under inward:qc,
 * or an approved write-off. A service bay is reached only by a job's own fitting (`viaJob`, ADR-011 §6).
 */
function checkRoute(from: Place, to: Place): void {
  notSame(from, to);
  notToFranchise(to);
  if (from.kind === 'job_work' || to.kind === 'job_work') {
    throw new AppError('use_job_work', 'Goods go to and from a job worker on a job work challan and receipt',
      [{ path: [from.kind === 'job_work' ? 'fromId' : 'toId'], code: 'use_job_work', message: 'Use job work for this place' }]);
  }
  if (from.kind === 'rejected' && to.kind !== 'rejected') {
    throw new AppError('needs_qc', 'Rejected stock goes back to selling only after it’s inspected again',
      [{ path: ['toId'], code: 'needs_qc', message: 'Rejects go only to another rejects place' }]);
  }
}

/** A re-inspection's route (§9): out of a rejects place, into a sellable one, never the same place. */
function checkRequalify(from: Place, to: Place): void {
  notSame(from, to);
  notToFranchise(to);
  if (from.kind !== 'rejected') {
    throw new AppError('not_a_rejects_place', 'A re-inspection takes goods out of a rejects place',
      [{ path: ['fromId'], code: 'not_a_rejects_place', message: 'Choose a place of kind Rejected' }]);
  }
  if (!to.sellable) {
    throw new AppError('place_not_sellable', 'Goods passed at re-inspection go back to a sellable place',
      [{ path: ['toId'], code: 'not_sellable', message: 'Choose a sellable place' }]);
  }
}

/** Posts a draft transfer: its stock, its entry, its lines' values and its number, last (ADR-008 §12). */
async function postTransfer(ctx: Ctx, id: string, viaJob = false): Promise<string> {
  const tx = stockTx(ctx);
  const [t] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for('update');
  // Its maker posting it at once (stock:move, or inward:qc for a re-inspection), within scope.
  const may = (key: string) => t !== undefined && ctx.can(key, { owner: t.createdBy });
  if (t === undefined || !(viaJob || may(t.requalified ? 'inward:qc' : 'stock:move'))) {
    throw new AppError('not_found', 'There is no such transfer');
  }
  if (t.status !== 'draft') throw wrongStatus('transfer', t.status, 'posted');
  const [from, to] = [await placeOf(ctx, t.fromId, 'fromId', { bay: viaJob }), await placeOf(ctx, t.toId, 'toId', { bay: viaJob })];
  if (t.requalified) checkRequalify(from, to);
  else checkRoute(from, to);
  const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id)).orderBy(asc(stockTransferLines.lineNo));
  // Into `demo`, serialised units take condition `demo` (F13); out of it they keep it.
  const moved = await postStock(ctx, { sourceTable: 'stock_transfers', sourceId: id, businessDate: t.businessDate,
    transfers: lines.map((l) => {
      const picks = picksOf<string>(l.picks);
      return { itemId: l.itemId, from: t.fromId, to: t.toId, sourceLineId: l.id, qty: quantityString().parse(l.qty), batches: picks.batches.map((b) =>
        ({ batchId: b.batchId, qty: quantityString().parse(b.qty) })), units: picks.serials.map((serialNo) => (to.kind === 'demo' ? { serialNo, condition: 'demo' as const } : { serialNo })) };
    }) });
  // Each line moves out of `from`, then into `to`, in the lines' order (the engine's).
  const outs = moved.filter((m) => m.direction === 'out');
  for (const [n, l] of lines.entries()) await tx.update(stockTransferLines).set({ value: outs[n]?.value ?? roundMoney('0') }).where(eq(stockTransferLines.id, l.id));
  // A re-inspection's units take the condition the inspection found, as condition_changed (§9).
  if (t.condition !== null) {
    await postUnitEvents(ctx, { sourceTable: 'stock_transfers', sourceId: id, businessDate: t.businessDate,
      changes: lines.flatMap((l) => picksOf<string>(l.picks).serials.map((serialNo) => ({ itemId: l.itemId, serialNo, kind: 'condition_changed' as const,
        condition: t.condition as UnitCondition }))) });
  }
  const entry = await moveEntry(ctx, 'stock_transfer', 'stock_transfers', id, t.businessDate, moved);
  const number = await nextNumber(ctx, TRANSFER_SERIES, t.businessDate);
  await tx.update(stockTransfers).set({ status: 'posted', number, postedEntryId: entry }).where(eq(stockTransfers.id, id));
  return number;
}

/** A transfer and its lines, written as drafted. */
async function insertTransfer(ctx: Ctx, input: In<typeof createStockTransfer>, extra: { requalified?: true; condition?: 'new' | 'used' }) {
  const tx = stockTx(ctx);
  const row = await insertOne(tx.insert(stockTransfers).values({ fromId: input.fromId, toId: input.toId, businessDate: input.businessDate,
    reason: input.reason, ...extra }).returning({ id: stockTransfers.id }));
  await tx.insert(stockTransferLines).values(input.lines.map((l, n) => ({ transferId: row.id, lineNo: n + 1, itemId: l.itemId, qty: l.qty,
    picks: { batches: l.batches, serials: l.serials } })));
  return row;
}

/** POST /stock/transfers (stock:move): posted at once. */
export async function addTransfer(ctx: Ctx, input: In<typeof createStockTransfer>): Promise<Out<typeof createStockTransfer>> {
  // ADR-006 §1's step 1 first: the company profile and period lock, then the transfer, the positions, the numbers.
  await holdPeriod(ctx, input.businessDate);
  const [from, to] = [await placeOf(ctx, input.fromId, 'fromId'), await placeOf(ctx, input.toId, 'toId')];
  checkRoute(from, to);
  await checkLines(ctx, input.lines);
  const row = await insertTransfer(ctx, input, {});
  return { id: row.id, number: await postTransfer(ctx, row.id) };
}

/** A part issued to a job (ADR-011 §6, RAD-185): from the parts store into the service bay, posted at once under the caller's
 * own key (jobs:work, checked by lib-service) rather than stock:move. The only way into a bay; it has no plain cancel. */
export async function transferForJob(ctx: Ctx, input: In<typeof createStockTransfer>): Promise<{ id: string; number: string }> {
  await holdPeriod(ctx, input.businessDate);
  const [from, to] = [await placeOf(ctx, input.fromId, 'fromId'), await placeOf(ctx, input.toId, 'toId', { bay: true })];
  // The setting names the bay; a place of another kind would let jobs:work move stock without stock:move.
  if (to.kind !== 'service_bay') throw new AppError('places_not_set', 'The service bay setting must name a place of kind Service bay', [{ path: ['toId'], code: 'places_not_set', message: 'Choose a service bay' }]);
  checkRoute(from, to);
  await checkLines(ctx, input.lines);
  const row = await insertTransfer(ctx, input, {});
  return { id: row.id, number: await postTransfer(ctx, row.id, true) };
}

/** The batches and serials a job's fitting transfer put in the bay for one item (ADR-011 §6): what the job's bill delivers. */
export async function fittedPicks(ctx: Ctx, transferId: string, itemId: string): Promise<{ batches: { batchId: string | null; qty: Quantity }[]; serials: string[] }> {
  const [line] = await stockTx(ctx).select({ picks: stockTransferLines.picks }).from(stockTransferLines)
    .where(and(eq(stockTransferLines.transferId, transferId), eq(stockTransferLines.itemId, itemId)));
  const picks = picksOf<string>(line?.picks ?? { batches: [], serials: [] });
  return { batches: picks.batches.map((b) => ({ batchId: b.batchId, qty: quantityString().parse(b.qty) })), serials: picks.serials };
}

/** POST /stock/transfers/requalify (inward:qc): rejects inspected again and moved back to a sellable place, posted at
 * once (§9, the architect on RAD-137). */
export async function requalifyTransfer(ctx: Ctx, input: In<typeof requalifyStockTransfer>): Promise<Out<typeof requalifyStockTransfer>> {
  await holdPeriod(ctx, input.businessDate);
  checkRequalify(await placeOf(ctx, input.fromId, 'fromId'), await placeOf(ctx, input.toId, 'toId'));
  await checkLines(ctx, input.lines);
  const row = await insertTransfer(ctx, input, { requalified: true, condition: input.condition });
  return { id: row.id, number: await postTransfer(ctx, row.id) };
}

/** DELETE /stock/transfers/:id (stock:move): a draft left from when a franchisee transfer waited for approval. */
export async function dropTransfer(ctx: Ctx, { id }: In<typeof deleteStockTransfer>): Promise<Out<typeof deleteStockTransfer>> {
  const t = await transferOf(ctx, id, 'stock:move', true);
  if (t.status !== 'draft') throw wrongStatus('transfer', t.status, 'deleted');
  // Its request, from before transfers stopped asking: closed, as no page is left to answer it.
  await withdrawPending(ctx, { kind: 'stock-transfer' }, id);
  await stockTx(ctx).delete(stockTransfers).where(eq(stockTransfers.id, id));
  return {};
}

/** POST /stock/transfers/:id/cancel (stock:move): its mirror, dated `businessDate` (RC-124). Refused once the goods
 * have left where it put them, or a unit on it has moved since (`goods_moved_on`). */
export async function cancelTransferNow(ctx: Ctx, { id, businessDate, reason }: In<typeof cancelStockTransfer>): Promise<Out<typeof cancelStockTransfer>> {
  await holdPeriod(ctx, businessDate);
  const t = await transferOf(ctx, id, 'stock:move', true);
  if (t.status !== 'posted') throw wrongStatus('transfer', t.status, 'cancelled');
  // Read as they stand, switched off or not: a transfer already posted into a place must still be refused by its kind.
  const [bay] = await stockTx(ctx).select({ id: locations.id }).from(locations).where(and(inArray(locations.id, [t.fromId, t.toId]), eq(locations.kind, 'service_bay')));
  if (bay !== undefined) throw new AppError('use_job', 'A part fitted to a job never goes back unbilled', [{ path: ['id'], code: 'use_job', message: 'Fitted parts are billed on the job' }]);
  notBefore(businessDate, t.businessDate, 'transfer');
  const undone = await undoMoves(ctx, { table: 'stock_transfers', id, businessDate, reason, postedEntryId: t.postedEntryId },
    ['not_enough_stock', 'batch_short', 'units_mismatch', 'unit_held', 'not_reversible'],
    'The goods have moved on since this transfer, so it can’t be undone: transfer them back instead', async () => {
    // A re-inspection undone: its units, back in rejects, take back the condition they had before it (§9).
    if (!t.requalified) return;
    const changed = await stockTx(ctx).select({ id: unitEvents.id, itemId: unitEvents.itemId, serialNo: unitEvents.serialNo,
      postedAt: unitEvents.postedAt }).from(unitEvents).where(and(eq(unitEvents.sourceTable, 'stock_transfers'), eq(unitEvents.sourceId, id),
      eq(unitEvents.kind, 'condition_changed')));
    const changes = [];
    for (const e of changed) changes.push({ itemId: e.itemId, serialNo: e.serialNo, kind: 'condition_changed' as const, condition: await conditionBefore(ctx, e) });
    await postUnitEvents(ctx, { sourceTable: 'stock_transfers', sourceId: id, businessDate, changes });
  });
  await stockTx(ctx).update(stockTransfers).set(undone).where(eq(stockTransfers.id, id));
  return {};
}

/** GET /stock/transfers (stock:read): newest first, a page at a time, the principal's own at `own` scope. */
export async function listTransfersPage(ctx: Ctx, input: In<typeof listStockTransfers>): Promise<Out<typeof listStockTransfers>> {
  const keyset = newestFirst(stockTransfers, input.after);
  const f = input.filter;
  const rows = await stockTx(ctx).select(header).from(stockTransfers).where(and(
    f.status === undefined ? undefined : eq(stockTransfers.status, f.status),
    // A place's transfers, out of it or into it (auditor-2 on #339).
    f.locationId === undefined ? undefined : or(eq(stockTransfers.fromId, f.locationId), eq(stockTransfers.toId, f.locationId)),
    stockFilter(ctx, stockTransfers, [stockTransfers.fromId, stockTransfers.toId], f),
    listScope(ctx, 'stock:read', stockTransfers.createdBy),
    keyset.after,
  )).orderBy(...keyset.order).limit(input.limit + 1);
  const { page, next } = datedPage(rows, input.limit);
  const names = await placeNames(ctx, page.flatMap((r) => [r.fromId, r.toId]));
  return { items: page.map((r) => ({ ...r, status: r.status as Status, fromName: names.get(r.fromId) ?? '', toName: names.get(r.toId) ?? '' })), next };
}

/** GET /stock/transfers/:id (stock:read): with its lines, their values once posted. */
export async function getTransferById(ctx: Ctx, { id }: In<typeof getStockTransfer>): Promise<Out<typeof getStockTransfer>> {
  const t = await transferOf(ctx, id, 'stock:read');
  const lines = await stockTx(ctx).select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id)).orderBy(asc(stockTransferLines.lineNo));
  const [labels, names] = [await itemLabels(ctx, lines.map((l) => l.itemId)), await placeNames(ctx, [t.fromId, t.toId])];
  const batchNos = await batchNumbers(ctx, lines.flatMap((l) => batchIdsOf(picksOf<string>(l.picks).batches)));
  return { id: t.id, number: t.number, fromId: t.fromId, fromName: names.get(t.fromId) ?? '', toId: t.toId, toName: names.get(t.toId) ?? '',
    businessDate: t.businessDate, status: t.status as Status, reason: t.reason,
    requalified: t.condition as 'new' | 'used' | null,
    lines: lines.map((l) => {
      const picks = picksOf<string>(l.picks);
      return { id: l.id, lineNo: l.lineNo, itemId: l.itemId, ...skuName(labels, l.itemId), qty: quantityString().parse(l.qty), serials: picks.serials,
        value: l.value, batches: shownBatches(picks.batches, batchNos) };
    }) };
}

