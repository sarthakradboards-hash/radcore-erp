// What's on hand of an item at a place (the architect on RAD-112), for the delivery and return forms: the quantity,
// each batch's, and the serialised units free to pick. Quantities only, no cost. A convenience, never the guard:
// posting checks every batch and unit again (RA007, RA008), so a unit someone takes meanwhile is refused there.
import { batches, items, locations, stockMovementBatches, stockMovements, stockTx, units } from '@radcore/db/stock';
import { partyNames } from '@radcore/lib-accounts';
import { dec, type In, LOCATION_KIND_CODES, LOCATION_KINDS, type Out, type Quantity, roundQty, UNIT_CONDITIONS } from '@radcore/lib-common';
import { type Ctx, cursorOf, found, pageRows } from '@radcore/lib-platform';
import { and, asc, count, eq, gt, inArray, isNull, like, min, or, sum as total } from 'drizzle-orm';
import { z } from 'zod';
import type { getOnHand } from '../contract.ts';
import { NEGATIVE_STOCK } from '../engine/stock.ts';
import { chassisKey, SELL_DAMAGED_UNITS, serialKey } from '../engine/units.ts';
import { batchQuantities, netQty } from '../rules/on-hand.ts';

// A unit in any of these can be picked, and a damaged one too where stock.sell_damaged_units allows it (Sarthak on RAD-112).
const PICKABLE = ['new', 'demo', 'used'] as const;
const conditionOf = z.enum(UNIT_CONDITIONS);
const SELLABLE = LOCATION_KIND_CODES.filter((k) => LOCATION_KINDS[k].sellable);
// An ordinary order can't take what's in the service bay (use_job): those parts are on a job (RAD-256).
const ORDER_KINDS = SELLABLE.filter((k) => k !== 'service_bay');
const BACKSLASH = String.fromCharCode(92);
/** A LIKE pattern for keys starting with `key`, its % and _ taken literally. */
export const prefix = (key: string) => `${[...key].map((c) => ('%_'.includes(c) || c === BACKSLASH ? BACKSLASH + c : c)).join('')}%`;

/** GET /stock/on-hand. */
export async function onHand(ctx: Ctx, input: In<typeof getOnHand>): Promise<Out<typeof getOnHand>> {
  const tx = stockTx(ctx);
  const item = await found(tx.select({ serialised: items.serialised, stocked: items.stocked }).from(items).where(eq(items.id, input.itemId)).limit(1), 'There is no such item');
  const [place] = await tx.select({ name: locations.name }).from(locations).where(eq(locations.id, input.locationId)).limit(1);
  const here = and(eq(stockMovements.itemId, input.itemId), eq(stockMovements.locationId, input.locationId));
  // Each direction's total, here and by batch: rules/on-hand.ts nets them.
  const moved = await tx.select({ direction: stockMovements.direction, qty: total(stockMovements.qty) }).from(stockMovements)
    .where(here).groupBy(stockMovements.direction);
  const byBatch = await tx.select({ batchId: stockMovementBatches.batchId, direction: stockMovements.direction, qty: total(stockMovementBatches.qty) })
    .from(stockMovementBatches).innerJoin(stockMovements, eq(stockMovements.id, stockMovementBatches.movementId)).where(here)
    .groupBy(stockMovementBatches.batchId, stockMovements.direction);
  const held = batchQuantities(byBatch);
  const known = held.flatMap((b) => (b.batchId === null ? [] : [b.batchId]));
  const named = known.length === 0 ? [] : await tx.select({ id: batches.id, batchNo: batches.batchNo, supplierId: batches.supplierId })
    .from(batches).where(inArray(batches.id, known));
  // When each batch first came in, wherever that was (a transfer moves it but doesn't make it newer): the oldest is listed first.
  const came = known.length === 0 ? [] : await tx.select({ batchId: stockMovementBatches.batchId, on: min(stockMovements.businessDate) })
    .from(stockMovementBatches).innerJoin(stockMovements, eq(stockMovements.id, stockMovementBatches.movementId))
    .where(and(eq(stockMovements.itemId, input.itemId), eq(stockMovements.direction, 'in'), inArray(stockMovementBatches.batchId, known)))
    .groupBy(stockMovementBatches.batchId);
  const age = new Map(came.map((x) => [x.batchId, x.on ?? '']));
  // Batch unknown is last: it came in on no day.
  const sortKey = (id: string | null, batchNo: string | null) => `${id === null ? '9' : age.get(id) ?? '9'} ${batchNo ?? ''} ${id ?? ''}`; // two suppliers can share a number
  const suppliers = await partyNames(ctx, named.flatMap((b) => (b.supplierId === null ? [] : [b.supplierId])));
  const batchRows = held.map((b) => {
    const n = named.find((x) => x.id === b.batchId);
    return { batchId: b.batchId, batchNo: n?.batchNo ?? null, supplierName: n?.supplierId == null ? null : suppliers.get(n.supplierId) ?? null,
      qty: b.qty };
  }).toSorted((a, b) => sortKey(a.batchId, a.batchNo).localeCompare(sortKey(b.batchId, b.batchNo)));
  return { position: netQty(moved), batches: batchRows, units: item.serialised ? await pickable(ctx, input) : null,
    locationName: place?.name ?? '', stocked: item.stocked, mayGoNegative: ctx.settings.get(NEGATIVE_STOCK) };
}

/** Each stocked item's free stock at the places an order sells from (not the service bay), many items in one read (RAD-256, ADR-007 §1); an item that isn't stocked
 * is left out. `qty` is what anyone may have: on hand, and for a serialised item the units a delivery could pick that are promised
 * to nobody. `held` counts the pickable units promised to each order line, which count for that line's order alone. */
export async function freeStock(ctx: Ctx, itemIds: readonly string[]): Promise<Map<string, { qty: Quantity; held: Map<string, number> }>> {
  if (itemIds.length === 0) return new Map();
  const tx = stockTx(ctx);
  const stocked = await tx.select({ id: items.id, serialised: items.serialised }).from(items)
    .where(and(inArray(items.id, [...new Set(itemIds)]), eq(items.stocked, true)));
  const serialised = stocked.filter((i) => i.serialised).map((i) => i.id);
  const onShelf = await sellableOnHand(ctx, stocked.filter((i) => !i.serialised).map((i) => i.id), ORDER_KINDS);
  const out = new Map(stocked.map((i) => [i.id, { qty: roundQty((onShelf.get(i.id) ?? []).reduce((s, p) => s.plus(dec(p.qty)), dec('0')), 3),
    held: new Map<string, number>() }]));
  if (serialised.length === 0) return out;
  const rows = await tx.select({ itemId: units.itemId, promisedTo: units.promisedTo, n: count() }).from(units)
    .innerJoin(locations, eq(locations.id, units.locationId))
    .where(and(inArray(units.itemId, serialised), eq(units.ownership, 'ours'), inArray(units.condition, pickableConditions(ctx)),
      inArray(locations.kind, [...ORDER_KINDS])))
    .groupBy(units.itemId, units.promisedTo);
  for (const r of rows) {
    const item = out.get(r.itemId)!;
    if (r.promisedTo === null) item.qty = roundQty(String(r.n), 3);
    else item.held.set(r.promisedTo, r.n);
  }
  return out;
}

const pickableConditions = (ctx: Ctx) => (ctx.settings.get(SELL_DAMAGED_UNITS) ? [...PICKABLE, 'damaged' as const] : [...PICKABLE]);

/** The serialised units free to pick here: ours, in a pickable condition, here, and promised to no other order line. */
async function pickable(ctx: Ctx, input: In<typeof getOnHand>) {
  const line = input.forDocument?.split(':')[1] ?? null;
  const key = cursorOf(z.object({ serialKey: z.string().max(80), id: z.uuid() }), input.after);
  const rows = await stockTx(ctx).select({ id: units.id, serialNo: units.serialNo, serialKey: units.serialKey, chassisNo: units.chassisNo,
    condition: units.condition, promisedTo: units.promisedTo, batchId: units.batchId, batchNo: batches.batchNo }).from(units)
    .leftJoin(batches, eq(batches.id, units.batchId))
    .where(and(eq(units.itemId, input.itemId), eq(units.locationId, input.locationId), eq(units.ownership, 'ours'),
      inArray(units.condition, pickableConditions(ctx)),
      line === null ? isNull(units.promisedTo) : or(isNull(units.promisedTo), eq(units.promisedTo, line)),
      input.q === undefined ? undefined : or(like(units.serialKey, prefix(serialKey(input.q))), like(units.chassisKey, prefix(chassisKey(input.q)))),
      key === undefined ? undefined : or(gt(units.serialKey, key.serialKey), and(eq(units.serialKey, key.serialKey), gt(units.id, key.id)))))
    .orderBy(asc(units.serialKey), asc(units.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ serialKey: last.serialKey, id: last.id }));
  return { items: page.map((u) => ({ unitId: u.id, serialNo: u.serialNo, chassisNo: u.chassisNo, condition: conditionOf.parse(u.condition),
    heldForThis: line !== null && u.promisedTo === line, batchId: u.batchId, batchNo: u.batchNo })),
    next };
}

/** Where each item is on hand at a sellable kind of location (LOCATION_KINDS, RAD-138): the positions holding more than
 * nothing, with their quantities, for spreading a bill's price difference over the stock still there (ADR-006 §4).
 * Quantities only, no values. Called after the positions are locked (holdStock), so it reads what the posting will. */
export async function sellableOnHand(ctx: Ctx, itemIds: readonly string[], kinds = SELLABLE): Promise<Map<string, { locationId: string; qty: Quantity }[]>> {
  const out = new Map(itemIds.map((id) => [id, [] as { locationId: string; qty: Quantity }[]]));
  if (itemIds.length === 0) return out;
  const rows = await stockTx(ctx).select({ itemId: stockMovements.itemId, locationId: stockMovements.locationId,
    direction: stockMovements.direction, qty: total(stockMovements.qty) }).from(stockMovements)
    .innerJoin(locations, eq(locations.id, stockMovements.locationId))
    .where(and(inArray(stockMovements.itemId, [...new Set(itemIds)]), inArray(locations.kind, [...kinds])))
    .groupBy(stockMovements.itemId, stockMovements.locationId, stockMovements.direction)
    .orderBy(asc(stockMovements.itemId), asc(stockMovements.locationId));
  for (const [key, own] of Map.groupBy(rows, (r) => `${r.itemId} ${r.locationId}`)) {
    const qty = netQty(own);
    const [itemId = '', locationId = ''] = key.split(' ');
    if (dec(qty).gt(0)) out.get(itemId)?.push({ locationId, qty });
  }
  return out;
}

/** What's on hand at each of these positions, keyed `itemId locationId` (RAD-138): a billed reject's price difference
 * goes onto what its rejects place still holds (ADR-008 §7). Quantities only. Called after the positions are locked. */
export async function quantitiesAt(ctx: Ctx, positions: readonly { itemId: string; locationId: string }[]): Promise<Map<string, Quantity>> {
  const out = new Map(positions.map((p) => [`${p.itemId} ${p.locationId}`, roundQty('0', 3)]));
  if (positions.length === 0) return out;
  const rows = await stockTx(ctx).select({ itemId: stockMovements.itemId, locationId: stockMovements.locationId,
    direction: stockMovements.direction, qty: total(stockMovements.qty) }).from(stockMovements)
    .where(and(inArray(stockMovements.itemId, [...new Set(positions.map((p) => p.itemId))]),
      inArray(stockMovements.locationId, [...new Set(positions.map((p) => p.locationId))])))
    .groupBy(stockMovements.itemId, stockMovements.locationId, stockMovements.direction);
  for (const [key, own] of Map.groupBy(rows, (r) => `${r.itemId} ${r.locationId}`)) if (out.has(key)) out.set(key, netQty(own));
  return out;
}

/** The positions still holding stock of an item, or at a place, with how much: what switching either off asks about
 * first (RAD-278, D-100, D-069). Quantities only. A warning, never the guard: nothing is locked. */
export async function heldStock(ctx: Ctx, of: { itemId: string } | { locationId: string }): Promise<{ itemId: string; qty: Quantity }[]> {
  const rows = await stockTx(ctx).select({ itemId: stockMovements.itemId, locationId: stockMovements.locationId,
    direction: stockMovements.direction, qty: total(stockMovements.qty) }).from(stockMovements)
    .where('itemId' in of ? eq(stockMovements.itemId, of.itemId) : eq(stockMovements.locationId, of.locationId))
    .groupBy(stockMovements.itemId, stockMovements.locationId, stockMovements.direction);
  return [...Map.groupBy(rows, (r) => `${r.itemId} ${r.locationId}`).values()]
    .map((own) => ({ itemId: own[0]!.itemId, qty: netQty(own) })).filter((p) => dec(p.qty).gt(0));
}
