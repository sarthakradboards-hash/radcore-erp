// What a count's differences and an adjustment post (M4-06, RAD-141; ADR-008 §10; ADR-006 §6, F14, F21): goods out at
// the location's average, goods in at it, or at the item's last `in` rate where the location holds none, else its
// purchase price (`no_estimate` when there's none of these), against the existing `stock_adjustment` account. The entry is netted by account, item and
// location, so a difference between batches alone posts none (F21).
import { stockMovements, stockTx } from '@radcore/db/stock';
import { postEntry, reverseEntriesOf, type JournalLine } from '@radcore/lib-accounts';
import { dec, formatDate, quantityString, roundMoney, type Money, type Rate, type UnitCondition, type Decimal } from '@radcore/lib-common';
import { AppError, principalId, type Ctx } from '@radcore/lib-platform';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { purchasePriceOf } from '../engine/issue.ts';
import { postStock, reverseStock, type PostedMovement, type StockIn, type StockOut } from '../engine/stock.ts';
import { shared, totalOf, unitCosts, unitKey } from '../engine/unit-cost.ts';
import { averageIssue, averageOf } from '../engine/valuation.ts';
import { averageCost, positionAt } from './cost.ts';

export type MoveOut = { lineId: string; itemId: string; qty: string; batches: { batchId: string | null; qty: string }[]; serials: string[] };
export type MoveIn = { lineId: string; itemId: string; qty: string; batches: { batchId: string | null; qty: string }[];
  units: { serialNo: string; condition: UnitCondition | null; chassisNo: string | null }[] };

/** The rate a gain comes in at: the location's average, else the item's last `in` rate anywhere (ADR-008 §10), else its
 * purchase price (the architect on RAD-144, as ADR-006 §4's estimate falls back). */
async function gainRate(ctx: Ctx, itemId: string, average: Rate | null): Promise<Rate> {
  if (average !== null) return average;
  const [last] = await stockTx(ctx).select({ rate: stockMovements.rate }).from(stockMovements)
    .where(and(eq(stockMovements.itemId, itemId), eq(stockMovements.direction, 'in'), isNotNull(stockMovements.rate)))
    .orderBy(desc(stockMovements.postedAt), desc(stockMovements.id)).limit(1);
  if (last?.rate != null) return last.rate as Rate;
  const price = await purchasePriceOf(ctx, itemId);
  if (price === undefined) {
    throw new AppError('no_estimate', 'This item has never come in and has no purchase price, so there’s no cost to bring it in at: set one, or receive it');
  }
  return price as Rate;
}

/** Between batches alone (F21): each gain takes its share of what went out, the last the remainder, so the sum is exact. */
function shareOf(outValue: Decimal, qtys: readonly string[], at: number): Money {
  const all = qtys.reduce((t, x) => t.plus(dec(x)), dec('0'));
  const share = (qty: string) => roundMoney(outValue.times(dec(qty)).div(all));
  return at === qtys.length - 1 ? roundMoney(qtys.slice(0, -1).reduce((t, x) => t.minus(dec(share(x))), outValue)) : share(qtys[at] ?? '0');
}

/** A draft's differences as they would post now (ADR-008 §10, the approver sees them), `qty` signed, by the posting's own
 * steps: each shortage off what's left, in line order, then the gains rated from what remains. Null where there is no
 * cost to go by. The posted value is the movement's own. `serials` are a serialised line's units, which move at their own
 * costs (D-105): a shortage's null when one isn't in stock; a found one keeps the cost it had, else takes its share. */
export async function expectedValues(ctx: Ctx, locationId: string, lines: readonly { itemId: string; qty: string; serials?: readonly string[] }[]): Promise<(Money | null)[]> {
  const costs = await unitCosts(ctx, lines.flatMap((l) => (l.serials ?? []).map((serialNo) => ({ itemId: l.itemId, serialNo }))));
  const costsOf = (l: { itemId: string; serials?: readonly string[] }) => (l.serials ?? []).map((serialNo) => costs.get(unitKey({ itemId: l.itemId, serialNo })));
  const values: (Money | null)[] = lines.map(() => roundMoney('0'));
  for (const itemId of new Set(lines.map((l) => l.itemId))) {
    const mine = lines.map((l, n) => ({ ...l, n })).filter((l) => l.itemId === itemId);
    const outs = mine.filter((l) => dec(l.qty).lt(0));
    const ins = mine.filter((l) => dec(l.qty).gt(0));
    let left = await positionAt(ctx, itemId, locationId);
    let outQty = dec('0');
    let outValue = dec('0');
    for (const o of outs) {
      const qty = quantityString().parse(dec(o.qty).neg().toFixed(3));
      // More than is there: posting will refuse it, so there is no value to show.
      const own = costsOf(o);
      const value = dec(qty).gt(left.qty) || own.includes(undefined) ? null
        : own.length > 0 ? totalOf(own.flatMap((c) => c ?? [])) : averageIssue(left, qty, left.qty, '');
      values[o.n] = value;
      if (value === null) continue;
      left = { qty: left.qty.minus(dec(qty)), value: left.value.minus(dec(value)) };
      outQty = outQty.plus(dec(qty));
      outValue = outValue.plus(dec(value));
    }
    const moves = outs.length > 0 && !ins.some((l) => l.serials?.length) && outQty.eq(ins.reduce((t, x) => t.plus(dec(x.qty)), dec('0')));
    for (const [k, i] of ins.entries()) {
      try {
        const line = moves ? shareOf(outValue, ins.map((x) => x.qty), k)
          : roundMoney(dec(i.qty).times(dec(await gainRate(ctx, itemId, averageOf([left])))));
        const own = costsOf(i);
        values[i.n] = own.length === 0 ? line : totalOf(shared(line, own.length).map((share, n) => own[n] ?? share));
      } catch (e) {
        if (!(e instanceof AppError && e.code === 'no_estimate')) throw e;
        values[i.n] = null;
      }
    }
  }
  return values;
}

/** Posts the outs and ins at `locationId`, a serialised shortage `scrapped` and a found unit `received` (with `batchNo`
 * as its batch, as are goods found that name none, the document's number), and the netted entry. Answers each line's value, and the entry's id or null. */
export async function postDifferences(ctx: Ctx, p: { sourceTable: string; sourceId: string; businessDate: string; locationId: string;
  kind: 'stock_adjustment'; outs: readonly MoveOut[]; ins: readonly MoveIn[]; batchNo: string }): Promise<{ values: Map<string, Money>; entryId: string | null }> {
  const q = (s: string) => quantityString().parse(s);
  const outs: StockOut[] = p.outs.map((o) => ({ itemId: o.itemId, locationId: p.locationId, sourceLineId: o.lineId, qty: q(o.qty),
    batches: o.batches.map((b) => ({ batchId: b.batchId, qty: q(b.qty) })), units: o.serials.map((serialNo) => ({ serialNo })),
    unitEvent: 'scrapped' as const }));
  // The shortages go out first, so an item whose gains match its shortages (a difference between batches alone, F21)
  // brings them in at exactly the value that went out, and its entry nets to nothing.
  const movedOut = outs.length === 0 ? [] : await postStock(ctx, { sourceTable: p.sourceTable, sourceId: p.sourceId, businessDate: p.businessDate, outs });
  const outOf = (itemId: string) => movedOut.filter((m) => m.itemId === itemId && m.direction === 'out');
  const ins: StockIn[] = [];
  for (const i of p.ins) {
    const sameItem = p.ins.filter((x) => x.itemId === i.itemId);
    const outQty = p.outs.filter((o) => o.itemId === i.itemId).reduce((t, o) => t.plus(dec(o.qty)), dec('0'));
    const inQty = sameItem.reduce((t, x) => t.plus(dec(x.qty)), dec('0'));
    const outValue = outOf(i.itemId).reduce((t, m) => t.plus(dec(m.value)), dec('0'));
    const moves = outQty.eq(inQty) && i.units.length === 0;
    ins.push({ itemId: i.itemId, locationId: p.locationId, sourceLineId: i.lineId, qty: q(i.qty), rate: await gainRate(ctx, i.itemId, await averageCost(ctx, i.itemId, p.locationId)),
      ...(moves ? { value: shareOf(outValue, sameItem.map((x) => x.qty), sameItem.indexOf(i)) } : {}), keptCost: true,
      batches: i.units.length > 0 || i.batches.length === 0 ? [{ batchNo: p.batchNo, qty: q(i.qty) }] : i.batches.map((b) => ({ batchId: b.batchId, qty: q(b.qty) })),
      units: i.units.map((u) => ({ serialNo: u.serialNo, batchNo: p.batchNo, ...(u.chassisNo === null ? {} : { chassisNo: u.chassisNo }),
        ...(u.condition === null ? {} : { condition: u.condition }) })), unitEvent: 'received' as const });
  }
  const moved = [...movedOut, ...(ins.length === 0 ? [] : await postStock(ctx, { sourceTable: p.sourceTable, sourceId: p.sourceId, businessDate: p.businessDate, ins }))];
  // The engine posts the outs, then the ins, each in the order given.
  const lineIds = [...p.outs.map((o) => o.lineId), ...p.ins.map((i) => i.lineId)];
  const values = new Map<string, Money>();
  for (const [n, m] of moved.filter((x) => x.direction !== 'revalue').entries()) {
    const id = lineIds[n];
    if (id !== undefined) values.set(id, roundMoney(dec(values.get(id) ?? '0').plus(dec(m.value))));
  }
  return { values, entryId: await entryOf(ctx, p, moved) };
}

/** Dr Stock in Hand and Cr Stock Adjustment for a gain, the other way for a shortage, netted by item and location. */
async function entryOf(ctx: Ctx, p: { sourceTable: string; sourceId: string; businessDate: string; kind: 'stock_adjustment' },
  moved: readonly PostedMovement[]): Promise<string | null> {
  const net = new Map<string, { itemId: string; locationId: string; value: ReturnType<typeof dec> }>();
  for (const m of moved) {
    const k = `${m.itemId} ${m.locationId}`;
    const signed = m.direction === 'out' ? dec(m.value).neg() : dec(m.value);
    net.set(k, { itemId: m.itemId, locationId: m.locationId, value: (net.get(k)?.value ?? dec('0')).plus(signed) });
  }
  const lines: JournalLine[] = [];
  for (const n of net.values()) {
    if (n.value.isZero()) continue;
    const amount = roundMoney(n.value.abs());
    const stock = { account: { system: 'stock' }, itemId: n.itemId, locationId: n.locationId };
    const adjustment = { account: { system: 'stock_adjustment' } };
    lines.push(n.value.isPositive() ? { ...stock, debit: amount } : { ...stock, credit: amount },
      n.value.isPositive() ? { ...adjustment, credit: amount } : { ...adjustment, debit: amount });
  }
  if (lines.length === 0) return null;
  return (await postEntry(ctx, { kind: p.kind, businessDate: p.businessDate, source: { table: p.sourceTable, id: p.sourceId }, lines })).id;
}

/** Dr Stock in Hand where the goods went, Cr where they left, by item; none when nothing moved has value (F13, F16). */
export async function moveEntry(ctx: Ctx, kind: 'stock_transfer' | 'job_work', table: string, id: string, businessDate: string,
  moved: readonly PostedMovement[]): Promise<string | null> {
  const lines: JournalLine[] = moved.filter((m) => dec(m.value).gt(0)).map((m) => ({ account: { system: 'stock' }, itemId: m.itemId,
    locationId: m.locationId, ...(m.direction === 'in' ? { debit: m.value } : { credit: m.value }) }));
  if (lines.length === 0) return null;
  return (await postEntry(ctx, { kind, businessDate, source: { table, id }, lines })).id;
}

/** A cancellation is dated on or after what it cancels (`date_before_source`). */
export function notBefore(businessDate: string, sourceDate: string, what: string): void {
  if (businessDate < sourceDate) {
    throw new AppError('date_before_source', 'A cancellation is dated on or after what it cancels',
      [{ path: ['businessDate'], code: 'date_before_source', message: `The ${what} is dated ${formatDate(sourceDate)}` }]);
  }
}

/** A posted document undone (RC-124): its stock mirror, any of the engine's `movedOn` codes refused as `goods_moved_on`
 * with `message`, then `between`, then its own entry, if it posted one, reversed. Answers what the document's row is set to. */
export async function undoMoves(ctx: Ctx, d: { table: string; id: string; businessDate: string; reason: string; postedEntryId: string | null },
  movedOn: readonly string[], message: string, between?: () => Promise<void>) {
  await reverseStock(ctx, { sourceTable: d.table, sourceId: d.id, businessDate: d.businessDate }).catch((e: unknown) => {
    if (e instanceof AppError && movedOn.includes(e.code)) throw new AppError('goods_moved_on', message);
    throw e;
  });
  await between?.();
  const [own] = d.postedEntryId === null ? [] : await reverseEntriesOf(ctx, { source: { table: d.table, id: d.id }, businessDate: d.businessDate, reason: d.reason });
  return { status: 'cancelled' as const, cancelledAt: new Date(), cancelledBy: principalId(ctx.principal), cancelReason: d.reason, cancelEntryId: own?.id ?? null };
}
