// Stock transfers (M4-06, RAD-141; ADR-008 §9, §12; ADR-006 §6, F13): goods from one location to another with a
// reason, posted at once through the engine, their entry one Stock in Hand line per location (ADR-006 §7). Into a
// franchisee's place while `stock.franchisee_transfer_approval` is on (Sarthak, default off), the transfer waits as a
// draft for someone else's approval (stock:approve), and approving posts it. Undone by its mirror (RC-124). A transfer
// is its maker's (created_by) for record scope.
import { locations, stockTransferLines, stockTransfers, stockTx, unitEvents } from '@radcore/db/stock';
import { holdPeriod, lockPeriod } from '@radcore/lib-accounts';
import { type In, type Out, type Quantity, quantityString, roundMoney, type UnitCondition } from '@radcore/lib-common';
import {
  AppError, type ApprovalSpec, approvedFor, awaitingApproval, type Ctx, defineSeries, defineSetting, insertOne, listScope, nextNumber,
  requestApproval, rowOf, withdrawPending, wrongStatus, aboutEach, readableIds } from '@radcore/lib-platform';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import type {
  cancelStockTransfer, createStockTransfer, deleteStockTransfer, getStockTransfer, listStockTransfers, requalifyStockTransfer,
  requestStockTransferApproval,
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
/** Whether a transfer into a franchisee's place waits for someone else's approval (Sarthak, 22 Nov: "Setting, default no"). */
export const FRANCHISEE_TRANSFER_APPROVAL = defineSetting('stock.franchisee_transfer_approval', z.boolean(), false, {
  label: 'Approve transfers to franchisees',
  description: 'Whether a stock transfer into a franchisee’s store waits for someone else’s approval before it posts.',
  input: { kind: 'yes_no' },
});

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

/**
 * Where a transfer may go (§9): never to the same place, never to or from a job work place (its own documents, §11),
 * and out of `rejected` only to another `rejected` place (the architect on RAD-141): through demo or in transit, rejects
 * would reach a selling shelf in two hops. Rejects leave only by a supplier return, M4-02's re-inspection under inward:qc,
 * or an approved write-off. A service bay is reached only by a job's own fitting (`viaJob`, ADR-011 §6).
 */
function checkRoute(from: Place, to: Place): void {
  notSame(from, to);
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
  if (from.kind !== 'rejected') {
    throw new AppError('not_a_rejects_place', 'A re-inspection takes goods out of a rejects place',
      [{ path: ['fromId'], code: 'not_a_rejects_place', message: 'Choose a place of kind Rejected' }]);
  }
  if (!to.sellable) {
    throw new AppError('place_not_sellable', 'Goods passed at re-inspection go back to a sellable place',
      [{ path: ['toId'], code: 'not_sellable', message: 'Choose a sellable place' }]);
  }
  // Into one of our own: a franchisee's store is reached by a plain transfer after, which keeps its own approval
  // (stock.franchisee_transfer_approval), so QC and that approval stay two steps (auditor-2 on #372).
  if (to.kind === 'franchisee') {
    throw new AppError('requalify_to_own_place', 'Re-inspect into one of our own places, then transfer to the franchisee',
      [{ path: ['toId'], code: 'requalify_to_own_place', message: 'Choose one of our own places' }]);
  }
}

/** Posts a draft transfer: its stock, its entry, its lines' values and its number, last (ADR-008 §12). */
async function postTransfer(ctx: Ctx, id: string, viaJob = false): Promise<string> {
  const tx = stockTx(ctx);
  const [t] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for('update');
  // Its maker posting it at once (stock:move, or inward:qc for a re-inspection), or its approver approving it
  // (stock:approve), within scope.
  const may = (key: string) => t !== undefined && ctx.can(key, { owner: t.createdBy });
  if (t === undefined || !(viaJob || (t.requalified ? may('inward:qc') : may('stock:move') || may('stock:approve')))) {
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

/** What the approver approves (§9): the transfer as drafted. */
type TransferVersion = { fromId: string; toId: string; businessDate: string; reason: string;
  lines: { itemId: string; qty: string; picks: { batches: { batchId: string | null; qty: string }[]; serials: string[] } }[] };

/** The franchisee transfer's approval (RAD-38): its maker asks (stock:move), someone else approves (stock:approve), and
 * approving posts it, so the period's locks come first (lockFirst, ADR-006 §1). */
export const transferApprovalSpec: ApprovalSpec<TransferVersion> = {
  kind: 'stock-transfer',
  table: 'stock_transfers',
  parts: ['stock_transfer_lines'],
  lockFirst: async (ctx) => { await lockPeriod(ctx); },
  async version(ctx, id, { forUpdate }) {
    const sel = stockTx(ctx).select().from(stockTransfers).where(eq(stockTransfers.id, id));
    const [t] = forUpdate ? await sel.for('update') : await sel;
    if (t === undefined || (!ctx.can('stock:move', { owner: t.createdBy }) && !ctx.can('stock:approve', { owner: t.createdBy }))) return null;
    const lines = await stockTx(ctx).select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id)).orderBy(asc(stockTransferLines.lineNo));
    return { fromId: t.fromId, toId: t.toId, businessDate: t.businessDate, reason: t.reason,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: quantityString().parse(l.qty), picks: picksOf<string>(l.picks) })) };
  },
  async about(ctx, rows) {
    const made = await stockTx(ctx).select({ id: stockTransfers.id, owner: stockTransfers.createdBy }).from(stockTransfers)
      .where(inArray(stockTransfers.id, rows.map((r) => r.recordId)));
    const names = await placeNames(ctx, rows.flatMap((r) => [r.version.fromId, r.version.toId]));
    return aboutEach(rows, readableIds(made, (owner) => ctx.can('stock:read', { owner })), (v) => ({ name: `${names.get(v.fromId) ?? ''} → ${names.get(v.toId) ?? ''}`,
      date: v.businessDate, note: v.reason }));
  },
  approved: async (ctx, id) => { await postTransfer(ctx, id); },
  // A refused transfer stays a draft, for its maker to throw away or send again.
};

/** A transfer and its lines, written as drafted. */
async function insertTransfer(ctx: Ctx, input: In<typeof createStockTransfer>, extra: { requalified?: true; condition?: 'new' | 'used' }) {
  const tx = stockTx(ctx);
  const row = await insertOne(tx.insert(stockTransfers).values({ fromId: input.fromId, toId: input.toId, businessDate: input.businessDate,
    reason: input.reason, ...extra }).returning({ id: stockTransfers.id }));
  await tx.insert(stockTransferLines).values(input.lines.map((l, n) => ({ transferId: row.id, lineNo: n + 1, itemId: l.itemId, qty: l.qty,
    picks: { batches: l.batches, serials: l.serials } })));
  return row;
}

/** POST /stock/transfers (stock:move): posted at once, or kept and sent for approval into a franchisee's place. */
export async function addTransfer(ctx: Ctx, input: In<typeof createStockTransfer>): Promise<Out<typeof createStockTransfer>> {
  // ADR-006 §1's step 1 first: the company profile and period lock, then the transfer, the positions, the numbers.
  await holdPeriod(ctx, input.businessDate);
  const [from, to] = [await placeOf(ctx, input.fromId, 'fromId'), await placeOf(ctx, input.toId, 'toId')];
  checkRoute(from, to);
  await checkLines(ctx, input.lines);
  const row = await insertTransfer(ctx, input, {});
  if (to.kind === 'franchisee' && ctx.settings.get(FRANCHISEE_TRANSFER_APPROVAL)) {
    return { id: row.id, number: null, approval: await requestApproval(ctx, transferApprovalSpec, row.id) };
  }
  return { id: row.id, number: await postTransfer(ctx, row.id), approval: null };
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

/** POST /stock/transfers/:id/approval (stock:move): a waiting transfer sent again, after a refusal. */
export async function askTransferApproval(ctx: Ctx, { id }: In<typeof requestStockTransferApproval>): Promise<Out<typeof requestStockTransferApproval>> {
  const t = await transferOf(ctx, id, 'stock:move', true);
  if (t.status !== 'draft') throw wrongStatus('transfer', t.status, 'sent for approval');
  return requestApproval(ctx, transferApprovalSpec, id);
}

/** DELETE /stock/transfers/:id (stock:move): a waiting draft, with its pending request closed (withdrawPending). */
export async function dropTransfer(ctx: Ctx, { id }: In<typeof deleteStockTransfer>): Promise<Out<typeof deleteStockTransfer>> {
  const t = await transferOf(ctx, id, 'stock:move', true);
  if (t.status !== 'draft') throw wrongStatus('transfer', t.status, 'deleted');
  await withdrawPending(ctx, transferApprovalSpec, id);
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

/** GET /stock/transfers/:id (stock:read): with its lines, their values once posted, and where its approval stands. */
export async function getTransferById(ctx: Ctx, { id }: In<typeof getStockTransfer>): Promise<Out<typeof getStockTransfer>> {
  const t = await transferOf(ctx, id, 'stock:read');
  const lines = await stockTx(ctx).select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id)).orderBy(asc(stockTransferLines.lineNo));
  const [labels, names, pending] = [await itemLabels(ctx, lines.map((l) => l.itemId)), await placeNames(ctx, [t.fromId, t.toId]),
    t.status === 'draft' && (await awaitingApproval(ctx, transferApprovalSpec, [id])).has(id)];
  // A posted one shows the approval it was posted by, if any (auditor-2 on #339).
  const approved = t.status !== 'draft' && (await approvedFor(ctx, transferApprovalSpec, [id])).has(id);
  const batchNos = await batchNumbers(ctx, lines.flatMap((l) => batchIdsOf(picksOf<string>(l.picks).batches)));
  return { id: t.id, number: t.number, fromId: t.fromId, fromName: names.get(t.fromId) ?? '', toId: t.toId, toName: names.get(t.toId) ?? '',
    businessDate: t.businessDate, status: t.status as Status, reason: t.reason,
    approval: approved ? 'approved' : pending ? 'pending' : 'none', requalified: t.condition as 'new' | 'used' | null,
    lines: lines.map((l) => {
      const picks = picksOf<string>(l.picks);
      return { id: l.id, lineNo: l.lineNo, itemId: l.itemId, ...skuName(labels, l.itemId), qty: quantityString().parse(l.qty), serials: picks.serials,
        value: l.value, batches: shownBatches(picks.batches, batchNos) };
    }) };
}

