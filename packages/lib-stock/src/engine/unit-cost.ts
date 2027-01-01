// A serialised item is costed unit by unit (ADR-006 §4, D-105): `units.cost` is what a unit is worth now, and
// `unit_events.value` what it moved at. The stock engine reads and shares those figures here; only the events' trigger
// writes a unit's cost, and the commit check holds each place's stock value to the cost of the units there (RA007).
import { stockTx, unitEvents, units } from '@radcore/db/stock';
import { dec, roundMoney, type Money } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { serialKey } from './units.ts';

type Named = { readonly itemId: string; readonly serialNo: string };
export const unitKey = (u: Named) => `${u.itemId} ${serialKey(u.serialNo)}`;

/** `total` shared equally over `n` units, each to 2 places, the last taking what's left. */
export function shared(total: Money | string, n: number): Money[] {
  const each = roundMoney(dec(total).div(n));
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? roundMoney(dec(total).minus(dec(each).times(n - 1))) : each));
}

export const totalOf = (values: readonly (Money | string)[]): Money => roundMoney(values.reduce((t, v) => t.plus(dec(v)), dec('0')));

/** What each named unit is worth now, by unitKey; one with no cost, or never seen, is left out. Read under lockUnits. */
export async function unitCosts(ctx: Ctx, named: readonly Named[]): Promise<Map<string, Money>> {
  if (named.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ itemId: units.itemId, serialNo: units.serialNo, cost: units.cost }).from(units)
    .where(or(...named.map((u) => and(eq(units.itemId, u.itemId), eq(units.serialKey, serialKey(u.serialNo))))));
  return new Map(rows.flatMap((r) => (r.cost === null ? [] : [[unitKey(r), roundMoney(r.cost)] as const])));
}

/** A unit leaving or moving takes its own cost; every unit that's ours has one. */
export function costOf(costs: ReadonlyMap<string, Money>, u: Named): Money {
  const cost = costs.get(unitKey(u));
  if (cost === undefined) throw new AppError('units_mismatch', `Unit ${u.serialNo} isn’t in stock`);
  return cost;
}

/** The units that are ours at a place: what a price difference on a serialised item is shared over (until D-105's bills
 * name their own receipt line's units). */
export async function unitsAt(ctx: Ctx, itemId: string, locationId: string): Promise<Named[]> {
  const rows = await stockTx(ctx).select({ serialNo: units.serialNo }).from(units)
    .where(and(eq(units.itemId, itemId), eq(units.locationId, locationId), eq(units.ownership, 'ours'))).orderBy(asc(units.serialKey));
  return rows.map((r) => ({ itemId, serialNo: r.serialNo }));
}

/** A difference on units, never taking a cost below 0: what each takes of it. The caller puts the rest to Cost of Goods
 * Sold. */
export const taken = (amount: Money | string, cost: Money | undefined): Money =>
  roundMoney(dec(amount).lt(dec(cost ?? '0').negated()) ? dec(cost ?? '0').negated() : dec(amount));

/** The units a document's price difference landed on, each with what it added, and where it is now if it's still ours
 * (a bill's cancellation takes it back off them, D-105). */
export async function revaluedUnits(ctx: Ctx, sourceTable: string, sourceId: string):
  Promise<{ itemId: string; serialNo: string; value: string; locationId: string | null }[]> {
  const rows = await stockTx(ctx).select({ itemId: unitEvents.itemId, serialNo: unitEvents.serialNo, value: unitEvents.value,
    ownership: units.ownership, locationId: units.locationId }).from(unitEvents).innerJoin(units, eq(units.id, unitEvents.unitId))
    .where(and(eq(unitEvents.sourceTable, sourceTable), eq(unitEvents.sourceId, sourceId), eq(unitEvents.kind, 'revalued')));
  return rows.map((r) => ({ itemId: r.itemId, serialNo: r.serialNo, value: r.value ?? '0', locationId: r.ownership === 'ours' ? r.locationId : null }));
}

/** What a sale naming these units is judged against (§4, D-105): the dearest of their costs, so no unit on the line goes
 * below its own unwarned; null when none has a cost, and the item's average stands. */
export async function dearestCost(ctx: Ctx, itemId: string, serials: readonly string[]): Promise<string | null> {
  const costs = [...(await unitCosts(ctx, serials.map((serialNo) => ({ itemId, serialNo })))).values()];
  return costs.reduce<string | null>((top, c) => (top === null || dec(c).gt(dec(top)) ? c : top), null);
}

/** The serials held for each order line (a booking's, RC-122): the units its confirmation names. */
export async function promisedSerials(ctx: Ctx, orderLineIds: readonly string[]): Promise<Map<string, string[]>> {
  const rows = orderLineIds.length === 0 ? [] : await stockTx(ctx).select({ line: units.promisedTo, serialNo: units.serialNo }).from(units)
    .where(inArray(units.promisedTo, [...orderLineIds]));
  const held = new Map<string, string[]>();
  for (const r of rows) held.set(r.line ?? '', [...held.get(r.line ?? '') ?? [], r.serialNo]);
  return held;
}
