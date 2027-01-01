// Putting right a serial after a sale (D-068, RAD-278): the customer has unit B, the sale says unit A. Approving it brings
// A back into stock and sends B out on the same delivery line, dated that day, each at its own cost (D-105). The invoice
// keeps every figure; the posted line's picks are read with the swap laid over them (swapped.ts).
import { deliveries, deliveryLines, salesTx, unitSwaps } from '@radcore/db/sales';
import { holdPeriod, postEntry, type JournalLine } from '@radcore/lib-accounts';
import { dec, roundMoney, roundQty, roundRate, type In, type Out } from '@radcore/lib-common';
import {
  aboutEach, AppError, type ApprovalSpec, awaitingApproval, type Ctx, principalId, principalsOf, readableIds, requestApproval, today, wrongStatus,
} from '@radcore/lib-platform';
import { holdStock, postStock, serialKey, soldCondition, unitFor } from '@radcore/lib-stock';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { requestUnitSwap } from '../contract.ts';
import { billOf, picksOf, returnedOf } from './delivered.ts';
import { deliveryOf } from './deliveries.ts';
import { swapped } from './swapped.ts';

type Asked = { deliveryLineId: string; serialOut: string; serialIn: string };

/** Everything the swap needs to be true, when asked and again when approved. The caller holds the delivery's lock. */
async function check(ctx: Ctx, d: { id: string; status: string; locationId: string }, s: Asked) {
  if (d.status !== 'posted') throw wrongStatus('delivery', d.status, 'corrected');
  const found = await salesTx(ctx).select({ id: deliveryLines.id, itemId: deliveryLines.itemId, qty: deliveryLines.qty, picks: deliveryLines.picks })
    .from(deliveryLines).where(and(eq(deliveryLines.id, s.deliveryLineId), eq(deliveryLines.deliveryId, d.id)));
  const [line] = await swapped(ctx, found);
  if (line === undefined) throw new AppError('not_on_source', 'That line isn’t on this delivery');
  const billed = await billOf(ctx, line.id);
  if (billed === undefined) {
    throw new AppError('swap_not_invoiced', 'This line isn’t invoiced yet: cancel the delivery and make it again with the right serial');
  }
  const back = (await returnedOf(ctx, [line])).get(line.id);
  const out = picksOf(line.picks).serials.find((x) => serialKey(x) === serialKey(s.serialOut));
  if (out === undefined || back?.serials.get(serialKey(out)) === true) {
    throw new AppError('not_on_source', 'That serial isn’t out on this line');
  }
  // A unit that went out on this line and came back would be listed twice, and the one still out could never return.
  if (picksOf(line.picks).serials.some((x) => serialKey(x) === serialKey(s.serialIn))) {
    throw new AppError('swap_unit_unavailable', 'This line already lists that serial');
  }
  const a = (await unitFor(ctx, line.itemId, out)).unit;
  const b = (await unitFor(ctx, line.itemId, s.serialIn, { lock: true })).unit;
  const condition = (await soldCondition(ctx, [line.id])).get(line.id) ?? 'new';
  if (a === null || b === null || b.ownership !== 'ours' || b.locationId !== d.locationId || b.promisedTo !== null || b.condition !== condition) {
    throw new AppError('swap_unit_unavailable', 'The right unit must be in stock at the delivery’s place, free, of this item and in the same condition');
  }
  if (b.needsChassis && b.chassisNo === null) throw new AppError('chassis_required', 'Record the right unit’s chassis number first');
  return { line, invoiceId: billed, a, b };
}

export async function askUnitSwap(ctx: Ctx, { id, reason, ...asked }: In<typeof requestUnitSwap>): Promise<Out<typeof requestUnitSwap>> {
  const d = await deliveryOf(ctx, id, 'deliveries:write', true);
  const { invoiceId, a, b } = await check(ctx, d, asked);
  const open = await salesTx(ctx).select({ id: unitSwaps.id, serialOut: unitSwaps.serialOut }).from(unitSwaps)
    .where(and(eq(unitSwaps.deliveryLineId, asked.deliveryLineId), isNull(unitSwaps.appliedAt)));
  const waiting = await awaitingApproval(ctx, unitSwapSpec, open.map((o) => o.id));
  if (open.some((o) => waiting.has(o.id) && serialKey(o.serialOut) === serialKey(a.serialNo))) {
    throw new AppError('swap_pending', 'A correction of this serial is already waiting for approval');
  }
  const [row] = await salesTx(ctx).insert(unitSwaps).values({ deliveryLineId: asked.deliveryLineId, invoiceId, reason,
    serialOut: a.serialNo, serialIn: b.serialNo, batchOutId: a.batchId, batchInId: b.batchId }).returning({ id: unitSwaps.id });
  if (row === undefined) throw new Error('the swap was not stored');
  return requestApproval(ctx, unitSwapSpec, row.id);
}

/** A delivery's corrections for its page: those approved and those still waiting; a refused one isn't shown. */
export async function swapsShown(ctx: Ctx, deliveryLineIds: readonly string[]) {
  const rows = deliveryLineIds.length === 0 ? [] : await salesTx(ctx).select().from(unitSwaps)
    .where(inArray(unitSwaps.deliveryLineId, [...deliveryLineIds])).orderBy(asc(unitSwaps.createdAt), asc(unitSwaps.id));
  const waiting = await awaitingApproval(ctx, unitSwapSpec, rows.filter((r) => r.appliedAt === null).map((r) => r.id));
  const shown = rows.filter((r) => r.appliedAt !== null || waiting.has(r.id));
  const who = await principalsOf(ctx, shown.map((r) => r.createdBy));
  return shown.map((r) => ({ id: r.id, serialOut: r.serialOut, serialIn: r.serialIn, askedBy: who(r.createdBy).displayName ?? r.createdBy, waiting: r.appliedAt === null }));
}

const swapOf = async (ctx: Ctx, id: string) => (await salesTx(ctx).select({ s: unitSwaps, deliveryId: deliveryLines.deliveryId })
  .from(unitSwaps).innerJoin(deliveryLines, eq(deliveryLines.id, unitSwaps.deliveryLineId)).where(eq(unitSwaps.id, id)))[0];

async function apply(ctx: Ctx, id: string): Promise<void> {
  const found = await swapOf(ctx, id);
  if (found === undefined) throw new Error(`swap ${id} is gone`);
  const { s } = found;
  const d = await deliveryOf(ctx, found.deliveryId, 'stock:approve', true);
  // The stock's turn before the checks read the units, as every writer of stock takes it.
  const [held] = await salesTx(ctx).select({ itemId: deliveryLines.itemId }).from(deliveryLines).where(eq(deliveryLines.id, s.deliveryLineId));
  if (held !== undefined) await holdStock(ctx, [{ itemId: held.itemId, locationId: d.locationId, serials: [s.serialOut, s.serialIn] }]);
  const { line, invoiceId, a, b } = await check(ctx, d, s);
  const one = roundQty('1', 3);
  const date = today();
  const moved = await postStock(ctx, { sourceTable: 'unit_swaps', sourceId: id, businessDate: date,
    outs: [{ itemId: line.itemId, locationId: d.locationId, sourceLineId: line.id, qty: one, batches: [{ batchId: b.batchId, qty: one }],
      units: [{ serialNo: b.serialNo }] }],
    ins: [{ itemId: line.itemId, locationId: d.locationId, sourceLineId: line.id, qty: one, rate: roundRate('0'),
      batches: [{ batchId: a.batchId, qty: one }], units: [{ serialNo: a.serialNo }], unitEvent: 'delivery_returned' }] });
  // A's cost comes back into stock and B's leaves; the difference is Cost of Goods Sold's (D-105).
  const value = (direction: 'in' | 'out') => dec(moved.find((m) => m.direction === direction)?.value ?? '0');
  const more = value('out').minus(value('in'));
  const stock = (direction: 'in' | 'out'): JournalLine[] => (value(direction).isZero() ? [] : [{ account: { system: 'stock' },
    itemId: line.itemId, locationId: d.locationId,
    ...(direction === 'in' ? { debit: roundMoney(value('in')) } : { credit: roundMoney(value('out')) }) }]);
  const cogs: JournalLine[] = more.isZero() ? [] : [more.gt(0) ? { account: { system: 'cogs' }, debit: roundMoney(more) }
    : { account: { system: 'cogs' }, credit: roundMoney(more.negated()) }];
  const booked = [...stock('in'), ...stock('out'), ...cogs];
  const entry = booked.length === 0 ? null
    : await postEntry(ctx, { kind: 'unit_swap', businessDate: date, source: { table: 'unit_swaps', id }, lines: booked });
  await salesTx(ctx).update(unitSwaps).set({ invoiceId, appliedAt: new Date(), appliedOn: date, postedEntryId: entry?.id ?? null }).where(eq(unitSwaps.id, id));
}

export const unitSwapSpec: ApprovalSpec<{ deliveryId: string; number: string | null; serialOut: string; serialIn: string; reason: string }> = {
  kind: 'unit-swap',
  table: 'unit_swaps',
  async version(ctx, id, { forUpdate }) {
    const found = await swapOf(ctx, id);
    if (found === undefined) return null;
    const [delivery] = await salesTx(ctx).select({ number: deliveries.number, owner: deliveries.owner }).from(deliveries)
      .where(eq(deliveries.id, found.deliveryId));
    if (delivery === undefined) return null;
    // Whoever decides it, or asked for it: asking reads the version too. The only scope check on a rejection and the queue.
    const decides = ctx.can('stock:approve', { owner: delivery.owner });
    if (!decides && found.s.createdBy !== principalId(ctx.principal)) return null;
    const as = decides ? 'stock:approve' : 'deliveries:write';
    // The delivery before the swap, as every writer of the delivery takes its lock.
    if (forUpdate) await deliveryOf(ctx, found.deliveryId, as, true);
    const { serialOut, serialIn, reason } = found.s;
    return { deliveryId: found.deliveryId, number: delivery.number, serialOut, serialIn, reason };
  },
  async about(ctx, rows) {
    const owned = rows.length === 0 ? [] : await salesTx(ctx).select({ id: deliveries.id, owner: deliveries.owner }).from(deliveries)
      .where(inArray(deliveries.id, rows.map((r) => r.version.deliveryId)));
    const may = readableIds(owned, (owner) => ctx.can('sales:read', { owner }));
    return aboutEach(rows, new Set(rows.filter((r) => may.has(r.version.deliveryId)).map((r) => r.recordId)),
      (v) => ({ ref: v.number, note: `${v.serialOut} → ${v.serialIn}. ${v.reason}` }));
  },
  lockFirst: (ctx) => holdPeriod(ctx, today()),
  approved: apply,
};
