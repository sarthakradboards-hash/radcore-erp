// Stock's reads for the stock screens (RAD-144): what's on hand, item by place, with each position's value and batches;
// and the serialised units, with each one's trail. Quantities and values come from the movements, as getOnHand's do
// (the architect on RAD-112): in less out, a revaluation moving value and no quantity.
import { after, batches, items, locations, searchWords, stockMovementBatches, stockMovements, stockTx, unitEvents, units } from '@radcore/db/stock';
import { dec, type In, indiaDate, LOCATION_KIND_CODES, type Out, roundMoney, roundQty, roundRate, UNIT_CONDITIONS, UNIT_EVENT_KINDS, UNIT_OWNERSHIPS } from '@radcore/lib-common';
import { type Ctx, cursorOf, found, pageRows } from '@radcore/lib-platform';
import { and, asc, count, eq, inArray, isNotNull, isNull, like, lte, ne, or, sum as total, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { getStockUnit, listStockMovements, listStockOnHand, listStockUnits, stockValuationContract } from '../contract.ts';
import { chassisKey, SELL_DAMAGED_UNITS, serialKey, unitsWrittenLike } from '../engine/units.ts';
import { batchQuantities, netQty } from '../rules/on-hand.ts';
import { ORDER_KINDS, prefix } from './on-hand.ts';

const POSITION_KEY = z.object({ sku: z.string().max(200), code: z.string().max(80), itemId: z.uuid(), locationId: z.uuid() });
const UNIT_KEY = z.object({ serialKey: z.string().max(80), id: z.uuid() });
const kindOf = z.enum(LOCATION_KIND_CODES);
const ownershipOf = z.enum(UNIT_OWNERSHIPS);
const conditionOf = z.enum(UNIT_CONDITIONS);
const eventKindOf = z.enum(UNIT_EVENT_KINDS).exclude(['revalued']);
const pairKey = (itemId: string, locationId: string) => `${itemId} ${locationId}`;

/**
 * GET /stock/positions. A position is held while its ins and outs differ: each side summed by item and place, and a
 * place with only outs (a negative-stock sale) or only ins counted too.
 * shortcut: each page sums every movement of the filtered items and places; when that's slow, keep positions in a table.
 */
export async function listPositions(ctx: Ctx, input: In<typeof listStockOnHand>): Promise<Out<typeof listStockOnHand>> {
  const page = await positionsPage(ctx, input);
  // The serialised units there that are promised to an order or a booking (D-064).
  const rows = page.items.length === 0 ? [] : await stockTx(ctx).select({ itemId: units.itemId, locationId: units.locationId, n: count() }).from(units)
    .where(and(isNotNull(units.promisedTo), or(...page.items.map((p) => and(eq(units.itemId, p.itemId), eq(units.locationId, p.locationId))))))
    .groupBy(units.itemId, units.locationId);
  const held = new Map(rows.map((r) => [pairKey(r.itemId, r.locationId!), r.n]));
  return { ...page, items: page.items.map((p) => ({ ...p, held: roundQty(String(held.get(pairKey(p.itemId, p.locationId)) ?? 0), 3) })) };
}

/** The positions page, as at `asAt` when it's given (stock valuation, RAD-160), else every movement. */
async function positionsPage(ctx: Ctx, input: In<typeof listStockOnHand>, asAt?: string) {
  const tx = stockTx(ctx);
  const f = input.filter;
  const key = cursorOf(POSITION_KEY, input.after);
  const m = stockMovements;
  const dated = asAt === undefined ? undefined : lte(m.businessDate, asAt);
  const within = and(f.itemId === undefined ? undefined : eq(m.itemId, f.itemId), f.locationId === undefined ? undefined : eq(m.locationId, f.locationId), dated);
  const side = (direction: 'in' | 'out') => tx.select({ itemId: m.itemId, locationId: m.locationId, qty: total(m.qty).as(`${direction}_qty`) })
    .from(m).where(and(eq(m.direction, direction), within)).groupBy(m.itemId, m.locationId).as(`${direction}s`);
  const [ins, outs] = [side('in'), side('out')];
  const held = tx.select({ itemId: m.itemId, locationId: m.locationId }).from(m)
    .where(and(inArray(m.direction, ['in', 'out']), within)).groupBy(m.itemId, m.locationId).as('held');
  const rows = await tx.select({ itemId: held.itemId, locationId: held.locationId, sku: items.sku, skuKey: items.skuKey, name: items.name,
    unit: items.unit, locationName: locations.name, kind: locations.kind, codeKey: locations.codeKey, inQty: ins.qty, outQty: outs.qty })
    .from(held).innerJoin(items, eq(items.id, held.itemId)).innerJoin(locations, eq(locations.id, held.locationId))
    .leftJoin(ins, and(eq(ins.itemId, held.itemId), eq(ins.locationId, held.locationId)))
    .leftJoin(outs, and(eq(outs.itemId, held.itemId), eq(outs.locationId, held.locationId)))
    .where(and(or(isNull(ins.qty), isNull(outs.qty), ne(ins.qty, outs.qty)), searchWords([items.sku, items.name], f.search),
      after([items.skuKey, locations.codeKey, items.id, locations.id], key && [key.sku, key.code, key.itemId, key.locationId], 'asc')))
    .orderBy(asc(items.skuKey), asc(locations.codeKey), asc(items.id), asc(locations.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ sku: last.skuKey, code: last.codeKey, itemId: last.itemId, locationId: last.locationId }));
  const [values, batchRows] = await Promise.all([positionValues(ctx, page, dated), positionBatches(ctx, page, dated)]);
  return {
    items: page.map((r) => ({ itemId: r.itemId, sku: r.sku, name: r.name, unit: r.unit, locationId: r.locationId, locationName: r.locationName,
      locationKind: kindOf.parse(r.kind), qty: netQty([{ direction: 'in', qty: r.inQty }, { direction: 'out', qty: r.outQty }]),
      value: values.get(pairKey(r.itemId, r.locationId)) ?? roundMoney('0'), batches: batchRows.get(pairKey(r.itemId, r.locationId)) ?? [] })),
    next,
  };
}

type Pair = { itemId: string; locationId: string };
// The page's own pairs, not every item with every place on it (auditor-2 and backend-3 on #394): one match per row.
const pairsWhere = (page: readonly Pair[]) => or(...page.map((p) => and(eq(stockMovements.itemId, p.itemId), eq(stockMovements.locationId, p.locationId))));

/** Each position's value: in, plus revaluations (signed), less out. */
async function positionValues(ctx: Ctx, page: readonly Pair[], dated?: SQL): Promise<Map<string, string>> {
  if (page.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ itemId: stockMovements.itemId, locationId: stockMovements.locationId, direction: stockMovements.direction,
    value: total(stockMovements.value) }).from(stockMovements).where(and(pairsWhere(page), dated))
    .groupBy(stockMovements.itemId, stockMovements.locationId, stockMovements.direction);
  const out = new Map<string, string>();
  for (const r of rows) {
    const k = pairKey(r.itemId, r.locationId);
    const v = dec(r.value ?? '0');
    out.set(k, roundMoney(dec(out.get(k) ?? '0').plus(r.direction === 'out' ? v.neg() : v)));
  }
  return out;
}

/** Each position's batches with stock, "batch unknown" (null) among them, by batch number. */
async function positionBatches(ctx: Ctx, page: readonly Pair[], dated?: SQL) {
  const out = new Map<string, { batchId: string | null; batchNo: string | null; qty: string }[]>();
  if (page.length === 0) return out;
  const tx = stockTx(ctx);
  const rows = await tx.select({ itemId: stockMovements.itemId, locationId: stockMovements.locationId, batchId: stockMovementBatches.batchId,
    direction: stockMovements.direction, qty: total(stockMovementBatches.qty) }).from(stockMovementBatches)
    .innerJoin(stockMovements, eq(stockMovements.id, stockMovementBatches.movementId)).where(and(pairsWhere(page), dated))
    .groupBy(stockMovements.itemId, stockMovements.locationId, stockMovementBatches.batchId, stockMovements.direction);
  const ids = [...new Set(rows.flatMap((r) => (r.batchId === null ? [] : [r.batchId])))];
  const named = new Map((ids.length === 0 ? [] : await tx.select({ id: batches.id, batchNo: batches.batchNo }).from(batches)
    .where(inArray(batches.id, ids))).map((b) => [b.id, b.batchNo]));
  for (const [k, own] of Map.groupBy(rows, (r) => pairKey(r.itemId, r.locationId))) {
    out.set(k, batchQuantities(own).map((b) => ({ ...b, batchNo: b.batchId === null ? null : named.get(b.batchId) ?? null }))
      .toSorted((a, b) => (a.batchNo ?? '').localeCompare(b.batchNo ?? '')));
  }
  return out;
}

/**
 * GET /reports/stock-valuation (RAD-160, ADR-009 §13): the positions as at a date (today when left out), each with its
 * value and average rate, and the value of everything the filter covers as at that day, one aggregate. Values are
 * cost(), masked without cost:read.
 */
export async function stockValuation(ctx: Ctx, input: In<typeof stockValuationContract>): Promise<Out<typeof stockValuationContract>> {
  const { asAt: asked, ...filter } = input.filter;
  const asAt = asked ?? indiaDate(new Date());
  const page = await positionsPage(ctx, { ...input, filter }, asAt);
  const m = stockMovements;
  const rows = await stockTx(ctx).select({ direction: m.direction, value: total(m.value) }).from(m).innerJoin(items, eq(items.id, m.itemId))
    .where(and(lte(m.businessDate, asAt), filter.itemId === undefined ? undefined : eq(m.itemId, filter.itemId),
      filter.locationId === undefined ? undefined : eq(m.locationId, filter.locationId), searchWords([items.sku, items.name], filter.search)))
    .groupBy(m.direction);
  const value = rows.reduce((s, r) => (r.direction === 'out' ? s.minus(dec(r.value ?? '0')) : s.plus(dec(r.value ?? '0'))), dec('0'));
  return { asAt, next: page.next, totals: { value: roundMoney(value) },
    // The service's value is always the figure; the output path masks it, and the rate with it, without cost:read.
    items: page.items.map((p) => ({ ...p, rate: typeof p.value !== 'string' || dec(p.qty).isZero() ? null : roundRate(dec(p.value).div(dec(p.qty))) })) };
}

const unitColumns = {
  id: units.id, serialNo: units.serialNo, serialKey: units.serialKey, chassisNo: units.chassisNo, itemId: units.itemId, sku: items.sku,
  name: items.name, ownership: units.ownership, locationId: units.locationId, locationName: locations.name, condition: units.condition,
  batchNo: batches.batchNo, promisedTo: units.promisedTo, cost: units.cost,
};
const unitsFrom = (ctx: Ctx) => stockTx(ctx).select(unitColumns).from(units).innerJoin(items, eq(items.id, units.itemId))
  .leftJoin(locations, eq(locations.id, units.locationId)).leftJoin(batches, eq(batches.id, units.batchId));
const unitOut = (u: { id: string; serialNo: string; chassisNo: string | null; itemId: string; sku: string; name: string; ownership: string;
  locationId: string | null; locationName: string | null; condition: string; batchNo: string | null; promisedTo: string | null;
  cost: string | null }) => ({
  id: u.id, serialNo: u.serialNo, chassisNo: u.chassisNo, itemId: u.itemId, sku: u.sku, name: u.name, ownership: ownershipOf.parse(u.ownership),
  locationId: u.locationId, locationName: u.locationName, condition: conditionOf.parse(u.condition), batchNo: u.batchNo, promised: u.promisedTo !== null,
  cost: u.cost === null ? null : roundMoney(u.cost),
});

/** What `free` narrows to. */
const freeFor = (ctx: Ctx, use: 'booking' | 'ride') => and(eq(units.ownership, 'ours'), isNull(units.promisedTo),
  ...(use === 'ride' ? [eq(units.condition, 'demo')]
    : [inArray(units.condition, ctx.settings.get(SELL_DAMAGED_UNITS) ? ['new', 'used', 'damaged'] : ['new', 'used']),
      eq(locations.active, true), inArray(locations.kind, ORDER_KINDS)]));

/** GET /stock/units, each row's `customer` left null (lib-service names them, as the events' numbers): by serial, `search` a prefix of a serial or a chassis number. */
export async function listUnitsPage(ctx: Ctx, input: In<typeof listStockUnits>): Promise<Out<typeof listStockUnits>> {
  const f = input.filter;
  const key = cursorOf(UNIT_KEY, input.after);
  const bare = f.search === undefined ? [] : await unitsWrittenLike(ctx, f.search);
  const rows = await unitsFrom(ctx).where(and(
    f.itemId === undefined ? undefined : eq(units.itemId, f.itemId),
    f.locationId === undefined ? undefined : eq(units.locationId, f.locationId),
    f.ownership === undefined ? undefined : eq(units.ownership, f.ownership),
    f.free === undefined ? undefined : freeFor(ctx, f.free),
    f.search === undefined ? undefined : or(like(units.serialKey, prefix(serialKey(f.search))), inArray(units.id, bare), like(units.chassisKey, prefix(chassisKey(f.search)))),
    after([units.serialKey, units.id], key && [key.serialKey, key.id], 'asc'),
  )).orderBy(asc(units.serialKey), asc(units.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ serialKey: last.serialKey, id: last.id }));
  return { items: page.map((u) => ({ ...unitOut(u), customer: null })), next };
}

/** GET /stock/units/:id: the unit, and its events oldest first. */
export async function getUnitById(ctx: Ctx, { id }: In<typeof getStockUnit>): Promise<Out<typeof getStockUnit>> {
  const u = await found(unitsFrom(ctx).where(eq(units.id, id)).limit(1), 'There is no such unit');
  const events = await stockTx(ctx).select({ id: unitEvents.id, kind: unitEvents.kind, businessDate: unitEvents.businessDate, postedAt: unitEvents.postedAt,
    locationId: unitEvents.locationId, locationName: locations.name, condition: unitEvents.condition, sourceTable: unitEvents.sourceTable,
    sourceId: unitEvents.sourceId }).from(unitEvents).leftJoin(locations, eq(locations.id, unitEvents.locationId))
    .where(and(eq(unitEvents.unitId, id), ne(unitEvents.kind, 'revalued'))).orderBy(asc(unitEvents.postedAt), asc(unitEvents.id));
  return { ...unitOut(u), events: events.map((e) => ({ id: e.id, kind: eventKindOf.parse(e.kind), businessDate: e.businessDate,
    postedAt: e.postedAt.toISOString(), locationId: e.locationId, locationName: e.locationName,
    condition: e.condition === null ? null : conditionOf.parse(e.condition), source: { table: e.sourceTable, id: e.sourceId }, number: null })) };
}

const MOVEMENT_KEY = z.object({ id: z.uuid() });

/**
 * GET /stock/movements, each row's `number` left null: the documents are other modules' too, so lib-service names them.
 * shortcut: each page reads every movement of the item, to work the balance out; when that's slow, keep it with positions.
 */
export async function listMovements(ctx: Ctx, input: In<typeof listStockMovements>): Promise<Out<typeof listStockMovements>> {
  const tx = stockTx(ctx);
  const m = stockMovements;
  const { itemId, locationId } = input.filter;
  const all = await tx.select({ id: m.id, businessDate: m.businessDate, direction: m.direction, qty: m.qty, value: m.value, locationName: locations.name,
    sourceTable: m.sourceTable, sourceId: m.sourceId, reverses: m.reversesMovementId }).from(m).innerJoin(locations, eq(locations.id, m.locationId))
    .where(and(eq(m.itemId, itemId), locationId === undefined ? undefined : eq(m.locationId, locationId), inArray(m.direction, ['in', 'out'])))
    .orderBy(asc(m.businessDate), asc(m.postedAt), asc(m.id));
  let running = dec('0');
  const history = all.map((r) => {
    running = r.direction === 'in' ? running.plus(dec(r.qty)) : running.minus(dec(r.qty));
    return { ...r, balance: running.toString() };
  }).toReversed();
  const key = cursorOf(MOVEMENT_KEY, input.after);
  const from = key === undefined ? 0 : history.findIndex((r) => r.id === key.id) + 1;
  const { page, next } = pageRows(history.slice(from, from + input.limit + 1), input.limit, (r) => ({ id: r.id }));
  const lots = page.length === 0 ? [] : await tx.select({ movementId: stockMovementBatches.movementId, batchNo: batches.batchNo, qty: stockMovementBatches.qty })
    .from(stockMovementBatches).leftJoin(batches, eq(batches.id, stockMovementBatches.batchId))
    .where(inArray(stockMovementBatches.movementId, page.map((r) => r.id))).orderBy(asc(batches.batchNo));
  const lotsOf = Map.groupBy(lots, (l) => l.movementId);
  return { next, items: page.map((r) => ({ id: r.id, businessDate: r.businessDate, direction: r.direction === 'in' ? 'in' as const : 'out' as const,
    qty: roundQty(r.qty, 3), balance: roundQty(r.balance, 3), value: roundMoney(r.value), locationName: r.locationName,
    source: { table: r.sourceTable, id: r.sourceId }, number: null, reversal: r.reverses !== null,
    batches: (lotsOf.get(r.id) ?? []).map((l) => ({ batchNo: l.batchNo, qty: roundQty(l.qty, 3) })) })) };
}
