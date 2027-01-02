// The units engine (ADR-006 §5; M2-06, RAD-94; RC-026, RC-027). Every change to a serialised unit is a row in
// `unit_events`, and the database's trigger applies it to `units`, which the runtime login can't write: so whatever
// path a document takes, it goes through here. A unit that moves rides on its stock movement: the stock engine
// (postStock) writes the events for a line's units with the line's movements. The changes that move no stock (a
// promise, a condition, a chassis number, a customer's vehicle in or out of service) are `postUnitEvents`. The
// database refuses an event its unit's state doesn't allow (RA008), and checks at commit that each movement has as
// many units as its quantity, batch by batch (RA007); this engine answers the plain mistakes first, by name.
import { escapeLike, items, stockTx, unitEvents, units } from '@radcore/db/stock';
import { holdPeriod } from '@radcore/lib-accounts';
import { asQuantity, dec, type Money, type UnitCondition, type UnitEventKind } from '@radcore/lib-common';
import { AppError, defineSetting, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, gt, inArray, isNotNull, ne, like, or } from 'drizzle-orm';
import { z } from 'zod';

/** One unit on a stock line: its serial, and on goods in, which of the line's batches it came in (when the line has
 * more than one), its chassis number and its condition from QC. A move may change its condition (to `demo`, say). */
export type UnitOnLine = {
  readonly serialNo: string;
  readonly batchNo?: string | null;
  readonly chassisNo?: string | null;
  readonly condition?: UnitCondition;
};

/** The events a stock line's units take, by the line's direction (§5): goods in, goods out, or a move. */
export type InUnitEvent = Extract<UnitEventKind, 'received' | 'returned' | 'delivery_returned'>;
export type OutUnitEvent = Extract<UnitEventKind, 'delivered' | 'returned_to_supplier' | 'scrapped'>;
export type MoveUnitEvent = Extract<UnitEventKind, 'moved' | 'sent_to_job_work' | 'received_from_job_work'>;

/** A change to a unit that moves no stock. `chassis_recorded` needs the change's reason first (lib-platform's
 * recordChangeReason, RAD-36); `taken_in` names the service bay; `reserved` the order line. */
export type UnitChange = {
  readonly kind: Extract<UnitEventKind, 'reserved' | 'released' | 'condition_changed' | 'chassis_recorded' | 'taken_in' | 'handed_back'>;
  readonly itemId: string;
  readonly serialNo: string;
  readonly promisedTo?: string;
  readonly condition?: UnitCondition;
  readonly chassisNo?: string;
  readonly locationId?: string;
};

/** An event as the engine writes it; the trigger fills in the unit, where it ends up, the time and the reason. */
export type UnitEventRow = {
  itemId: string; serialNo: string; kind: UnitEventKind; outMovementId?: string; inMovementId?: string;
  locationId?: string; condition?: UnitCondition; promisedTo?: string; saleLineId?: string; batchId?: string | null;
  chassisNo?: string; value?: Money | undefined; revalueMovementId?: string;
};

/** A serial as the database keys it (`serial_key`): upper case, without spaces (§5). A serial is printable ASCII
 * (`ck_units_serial`), so this and the database's expression always agree. */
export const serialKey = (serialNo: string): string => serialNo.toUpperCase().replace(/\s/g, '');
/** A chassis number as `units.chassis_key` holds it: upper case, without spaces or hyphens. */
export const chassisKey = (chassisNo: string): string => chassisNo.toUpperCase().replace(/[\s-]/g, '');

/** Whether an item is serialised, and its unit with this serial as it stands, or null: for another library judging a
 * unit before it promises it (a booking, RAD-117). With `lock`, the unit's row is held FOR UPDATE, so what's judged
 * stays true until the promise is written (auditor-2 on #286). */
export async function unitFor(ctx: Ctx, itemId: string, serialNo: string, o: { lock?: boolean } = {}): Promise<{ serialised: boolean; unit: {
  id: string; ownership: string; condition: string; locationId: string | null; promisedTo: string | null;
  serialNo: string; batchId: string | null; chassisNo: string | null; needsChassis: boolean } | null }> {
  const [item] = await stockTx(ctx).select({ serialised: items.serialised, hasChassis: items.hasChassis }).from(items).where(eq(items.id, itemId)).limit(1);
  const q = stockTx(ctx).select({ id: units.id, ownership: units.ownership, condition: units.condition, locationId: units.locationId,
    promisedTo: units.promisedTo, serialNo: units.serialNo, batchId: units.batchId, chassisNo: units.chassisNo }).from(units).where(and(eq(units.itemId, itemId), eq(units.serialKey, serialKey(serialNo)))).limit(1);
  const [unit] = o.lock === true ? await q.for('update') : await q;
  return { serialised: item?.serialised === true, unit: unit === undefined ? null : { ...unit, needsChassis: item?.hasChassis === true } };
}

/** Who holds each of an item's serials now (ADR-006 §5): `ours`, `customer` or `gone`, keyed by serialKey; a serial
 * never seen is left out. One read, for a receipt's serial_sold and serial_in_stock before the database's RA008. */
export async function unitOwners(ctx: Ctx, itemId: string, serials: readonly string[]): Promise<Map<string, string>> {
  if (serials.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ key: units.serialKey, ownership: units.ownership }).from(units)
    .where(and(eq(units.itemId, itemId), inArray(units.serialKey, serials.map(serialKey))));
  return new Map(rows.map((r) => [r.key, r.ownership]));
}

/** For goods coming in: the serial a unit of the item already has that is `serialNo` but for its hyphens, whatever
 * became of that unit; nothing for one the books hold exactly as typed, whose own refusals apply. `serial_key` keeps
 * the hyphens (the architect on RAD-278).
 * shortcut: two receipts saving the two spellings at the same instant both pass; a second unique key if that happens. */
export async function otherSpellings(ctx: Ctx, named: readonly { itemId: string; serialNo: string }[]):
  Promise<(itemId: string, serialNo: string) => string | undefined> {
  if (named.length === 0) return () => undefined;
  const rows = await stockTx(ctx).select({ itemId: units.itemId, serialNo: units.serialNo, key: units.serialKey }).from(units)
    // The items' units read once and compared here: a LIKE per serial took seconds on a big sheet.
    .where(inArray(units.itemId, [...new Set(named.map((u) => u.itemId))]));
  const exact = new Set(rows.map((r) => `${r.itemId} ${r.key}`));
  const bare = new Map(rows.map((r) => [`${r.itemId} ${chassisKey(r.serialNo)}`, r.serialNo]));
  return (itemId, serialNo) => (exact.has(`${itemId} ${serialKey(serialNo)}`) ? undefined : bare.get(`${itemId} ${chassisKey(serialNo)}`));
}

/** What a person is told of one (D-065). */
export const spelledOtherwise = (held: string): string => `This item already has ${held}. Type it that way if it’s the same unit.`;

/** The units whose serial, read without its hyphens, starts with what was typed (or holds it, with `anywhere`), for a
 * search (D-027); `serial_key` itself keeps them (ADR-006 §5). Nothing for a text of hyphens alone.
 * shortcut: LIKE narrows and this code judges, with no index, and reads the first 20,000 only; add a generated column when units
 * pass that. */
export async function unitsWrittenLike(ctx: Ctx, text: string, anywhere = false): Promise<string[]> {
  const bare = chassisKey(text);
  if (bare === '') return [];
  const pattern = `${anywhere ? '%' : ''}${Array.from(bare, escapeLike).join('%')}%`;
  // Typed without a hyphen, only keys with one are needed: the plain search finds the rest. Capped, as one query takes 65,535
  // values at most.
  const rows = await stockTx(ctx).select({ id: units.id, key: units.serialKey }).from(units)
    .where(and(like(units.serialKey, pattern), text.includes('-') ? undefined : like(units.serialKey, '%-%'))).orderBy(asc(units.serialKey)).limit(20_000);
  return rows.filter((r) => { const at = r.key.replaceAll('-', '').indexOf(bare); return anywhere ? at >= 0 : at === 0; }).map((r) => r.id);
}

/** The chassis numbers of these units, keyed `itemId:serialKey`; a unit with none is left out (a printout's, D-015). */
export async function chassisNumbers(ctx: Ctx, named: readonly { itemId: string; serialNo: string }[]): Promise<Map<string, string>> {
  if (named.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ itemId: units.itemId, key: units.serialKey, chassisNo: units.chassisNo }).from(units)
    .where(or(...named.map((u) => and(eq(units.itemId, u.itemId), eq(units.serialKey, serialKey(u.serialNo))))));
  return new Map(rows.flatMap((r) => (r.chassisNo === null ? [] : [[`${r.itemId}:${r.key}`, r.chassisNo] as const])));
}

/** Which of these documents changed their units after `since` (a reprint's, D-015). */
export async function unitsChangedAfter(ctx: Ctx, sourceTable: string, sourceIds: readonly string[], since: Date): Promise<Set<string>> {
  if (sourceIds.length === 0) return new Set();
  const rows = await stockTx(ctx).select({ id: unitEvents.sourceId }).from(unitEvents).where(and(eq(unitEvents.sourceTable, sourceTable),
    inArray(unitEvents.sourceId, [...sourceIds]), gt(unitEvents.postedAt, since)));
  return new Set(rows.map((r) => r.id));
}

/** The serialised items among `itemIds`. */
export async function serialisedItems(ctx: Ctx, itemIds: readonly string[]): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await stockTx(ctx).select({ id: items.id }).from(items)
    .where(and(inArray(items.id, [...new Set(itemIds)]), eq(items.serialised, true)));
  return new Set(rows.map((r) => r.id));
}

/** Which of the items are not stocked (service items, ADR-011 §6): they move no stock. */
export async function unstockedItems(ctx: Ctx, itemIds: readonly string[]): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await stockTx(ctx).select({ id: items.id }).from(items).where(and(inArray(items.id, [...new Set(itemIds)]), eq(items.stocked, false)));
  return new Set(rows.map((r) => r.id));
}

/** A line naming a service item is refused: a caller leaves such a line out, so the movements postStock answers stay in step with its lines. */
export async function refuseUnstocked(ctx: Ctx, lines: readonly { itemId: string }[]): Promise<void> {
  const service = await unstockedItems(ctx, lines.map((l) => l.itemId));
  const n = lines.findIndex((l) => service.has(l.itemId));
  if (n >= 0) throw new AppError('invalid_input', 'That item is not kept in stock', [{ path: ['lines', n, 'itemId'], code: 'not_stocked', message: 'This item is not kept in stock' }]);
}

/**
 * A serialised item's line names a unit for each piece, each serial once in the posting; any other item's line names
 * none. Answered by name before the database's commit check (RA007).
 */
export function checkUnits(lines: readonly { itemId: string; qty: string; units?: readonly UnitOnLine[] }[], serialised: ReadonlySet<string>): void {
  const seen = new Set<string>();
  lines.forEach((line, n) => {
    const named = line.units ?? [];
    if (!serialised.has(line.itemId)) {
      if (named.length > 0) {
        throw new AppError('not_serialised', 'This item isn’t serialised, so its lines name no units',
          [{ path: ['lines', n, 'units'], code: 'not_serialised', message: 'Leave the serial numbers out' }]);
      }
      return;
    }
    if (!dec(line.qty).eq(named.length)) {
      throw new AppError('units_mismatch', 'Each unit on the line needs its serial number',
        [{ path: ['lines', n, 'units'], code: 'mismatch', message: `${String(named.length)} serial numbers for a quantity of ${asQuantity(line.qty)}` }]);
    }
    for (const u of named) {
      const k = `${line.itemId} ${serialKey(u.serialNo)}`;
      if (seen.has(k)) {
        throw new AppError('serial_twice', 'A serial number is named twice',
          [{ path: ['lines', n, 'units'], code: 'twice', message: `${u.serialNo} is named twice` }]);
      }
      seen.add(k);
    }
  });
}

/** The units a posting names that already exist, and those still promised to the order lines whose promises it ends,
 * locked together `ORDER BY id FOR UPDATE` (§1's step 4, after the positions and batches), so two postings naming the
 * same units take turns in one order (the architect on RAD-117: a release locked after the delivered units could
 * deadlock against another delivery naming both). Answers the promised ones, for their release. */
export async function lockUnits(ctx: Ctx, named: readonly { itemId: string; serialNo: string }[], endingPromisesOf: readonly string[] = []):
  Promise<{ itemId: string; serialNo: string; promisedTo: string }[]> {
  if (named.length === 0 && endingPromisesOf.length === 0) return [];
  const rows = await stockTx(ctx).select({ id: units.id, itemId: units.itemId, serialNo: units.serialNo, promisedTo: units.promisedTo })
    .from(units).where(or(...named.map((u) => and(eq(units.itemId, u.itemId), eq(units.serialKey, serialKey(u.serialNo)))),
      endingPromisesOf.length === 0 ? undefined : inArray(units.promisedTo, [...endingPromisesOf])))
    .orderBy(asc(units.id)).for('update');
  return rows.filter((r): r is typeof r & { promisedTo: string } => r.promisedTo !== null && endingPromisesOf.includes(r.promisedTo));
}

/** A unit going out that's held for another order line (a booking's, RC-122): answered by name, before the database's
 * RA008. Run under the units' locks. */
export async function checkHeld(ctx: Ctx, outs: readonly { itemId: string; orderLineId?: string; units?: readonly UnitOnLine[] }[]): Promise<void> {
  for (const [n, o] of outs.entries()) {
    const keys = (o.units ?? []).map((u) => serialKey(u.serialNo));
    if (keys.length === 0) continue;
    const [held] = await stockTx(ctx).select({ serialNo: units.serialNo }).from(units).where(and(eq(units.itemId, o.itemId),
      inArray(units.serialKey, keys), isNotNull(units.promisedTo),
      o.orderLineId === undefined ? undefined : ne(units.promisedTo, o.orderLineId))).limit(1);
    if (held !== undefined) {
      throw new AppError('unit_held', `${held.serialNo} is held for another order`,
        [{ path: ['lines', n, 'units'], code: 'unit_held', message: `${held.serialNo} is held for another order: choose another unit` }]);
    }
  }
}

/**
 * Ends every promise to these order lines (RC-122): a `released` event for each unit still promised to one. For a
 * document that ends a line's hold without delivering it, such as a cancelled booking; a delivery ends them through
 * postStock's `endingPromisesOf`, in the same lock as its own units. Route-less: the owning library decides when.
 */
export async function releasePromises(ctx: Ctx, p: { sourceTable: string; sourceId: string; businessDate: string;
  orderLineIds: readonly string[] }): Promise<void> {
  if (p.orderLineIds.length === 0) return;
  await holdPeriod(ctx, p.businessDate); // §1's step 1, as every posting
  const promised = await lockUnits(ctx, [], p.orderLineIds);
  await writeUnitEvents(ctx, p, promised.map((u) => ({ itemId: u.itemId, serialNo: u.serialNo, kind: 'released' })));
}

/** Whether a damaged unit may be sold as it is (Sarthak on RAD-112: "Setting, default off"; the architect's proposal). */
export const SELL_DAMAGED_UNITS = defineSetting('stock.sell_damaged_units', z.boolean(), false, {
  label: 'Sell damaged units as they are',
  description: 'Whether a delivery may take a unit marked damaged. Off: change its condition or move it first.',
  input: { kind: 'yes_no' },
});

/** A delivery may not name a damaged unit unless the setting allows it (the architect on RAD-112): to sell one, change
 * its condition or move it. Checked under the units' locks, so the on-hand read's picker isn't the only guard. */
export async function refuseDamaged(ctx: Ctx, named: readonly { itemId: string; serialNo: string }[]): Promise<void> {
  if (named.length === 0 || ctx.settings.get(SELL_DAMAGED_UNITS)) return;
  const [hit] = await stockTx(ctx).select({ serialNo: units.serialNo }).from(units)
    .where(and(eq(units.condition, 'damaged'), or(...named.map((u) => and(eq(units.itemId, u.itemId), eq(units.serialKey, serialKey(u.serialNo)))))))
    .limit(1);
  if (hit !== undefined) throw new AppError('unit_damaged', `Unit ${hit.serialNo} is damaged: change its condition or move it before you sell it`);
}

/** A unit going out must still be ours and at the place its line leaves from: one sold at another till meanwhile is refused here,
 * naming the unit, not a line (the caller's lines include ones the engine never sees, such as a service item's) (`units_mismatch`, as a cancel's moved-on unit is), so the cashier knows which to change; the database's RA008
 * would say it as a server error. Run under the units' locks. */
export async function refuseGone(ctx: Ctx, outs: readonly { itemId: string; locationId: string; units?: readonly UnitOnLine[] | undefined }[],
  transfers: readonly { itemId: string; from: string; units?: readonly UnitOnLine[] | undefined }[]): Promise<void> {
  const lines = [...outs, ...transfers.map((t) => ({ itemId: t.itemId, locationId: t.from, units: t.units }))];
  for (const l of lines) {
    const keys = (l.units ?? []).map((u) => serialKey(u.serialNo));
    if (keys.length === 0) continue;
    const rows = await stockTx(ctx).select({ key: units.serialKey, ownership: units.ownership, locationId: units.locationId })
      .from(units).where(and(eq(units.itemId, l.itemId), inArray(units.serialKey, keys)));
    const here = new Set(rows.filter((r) => r.ownership === 'ours' && r.locationId === l.locationId).map((r) => r.key));
    const gone = (l.units ?? []).find((u) => !here.has(serialKey(u.serialNo)));
    if (gone !== undefined) {
      throw new AppError('units_mismatch', `${gone.serialNo} is no longer in stock here: choose another unit`,
        [{ path: ['units'], code: 'gone', message: `${gone.serialNo} is no longer in stock here: choose another unit` }]);
    }
  }
}

/** Each delivery line's units are of one condition (the architect on RAD-112), so an invoice line billing part of it
 * carries the line's one condition: a mixed line is refused (`mixed_condition`), naming the odd units. Read under the
 * units' locks; answers each unit's condition, by item and serial key, for its `delivered` event to record. */
export async function oneCondition(ctx: Ctx, lines: readonly { itemId: string; units?: readonly UnitOnLine[] }[]): Promise<Map<string, UnitCondition>> {
  const named = lines.flatMap((l) => (l.units ?? []).map((u) => ({ itemId: l.itemId, serialNo: u.serialNo })));
  if (named.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ itemId: units.itemId, key: units.serialKey, condition: units.condition }).from(units)
    .where(or(...named.map((u) => and(eq(units.itemId, u.itemId), eq(units.serialKey, serialKey(u.serialNo))))));
  const conditions = new Map(rows.map((r) => [`${r.itemId}:${r.key}`, r.condition as UnitCondition]));
  for (const l of lines) {
    const own = (l.units ?? []).map((u) => ({ serialNo: u.serialNo, condition: conditions.get(`${l.itemId}:${serialKey(u.serialNo)}`) }));
    const count = (c: UnitCondition | undefined) => own.filter((u) => u.condition === c).length;
    const most = own.map((u) => u.condition).reduce((m, c) => (count(c) > count(m) ? c : m), own[0]?.condition);
    const odd = own.filter((u) => u.condition !== most);
    if (odd.length > 0) {
      const which = odd.map((u) => `${u.serialNo} is ${u.condition ?? 'unknown'}`).join(', ');
      throw new AppError('mixed_condition', `${which} and the rest are ${most ?? 'unknown'}: put each condition on its own line`);
    }
  }
  return conditions;
}

/** A sale line's one condition, as an invoice line carries it (the architect on RAD-112: the buyer is told): the
 * condition its units left with on their delivery (its `delivered` events), frozen then; none when they were new or the
 * line has no units. Worst first (damaged, used, demo), though a line holds one condition (oneCondition). */
export async function soldCondition(ctx: Ctx, saleLineIds: readonly string[]): Promise<Map<string, Exclude<UnitCondition, 'new'> | null>> {
  const rows = saleLineIds.length === 0 ? [] : await stockTx(ctx).select({ line: unitEvents.saleLineId, condition: unitEvents.condition })
    .from(unitEvents).where(and(eq(unitEvents.kind, 'delivered'), inArray(unitEvents.saleLineId, [...saleLineIds])));
  const worst = (['damaged', 'used', 'demo'] as const);
  return new Map(saleLineIds.map((id) => {
    const seen = new Set(rows.filter((r) => r.line === id).map((r) => r.condition));
    return [id, worst.find((c) => seen.has(c)) ?? null];
  }));
}

/** Each sale line's units still out with the customer, and the batch each left in: what goods back must name, since a
 * unit's batch must match its movement's (RA008). A unit that came back has left its line. */
export async function soldUnits(ctx: Ctx, saleLineIds: readonly string[]): Promise<Map<string, { serialNo: string; batchId: string | null }[]>> {
  const rows = saleLineIds.length === 0 ? [] : await stockTx(ctx).select({ line: units.saleLineId, serialNo: units.serialNo,
    batchId: units.batchId }).from(units).where(inArray(units.saleLineId, [...saleLineIds])).orderBy(asc(units.serialNo));
  const out = new Map(saleLineIds.map((id) => [id, [] as { serialNo: string; batchId: string | null }[]]));
  for (const r of rows) if (r.line !== null) out.get(r.line)?.push({ serialNo: r.serialNo, batchId: r.batchId });
  return out;
}

/** Writes a document's unit events, in the order given; the trigger applies each to its unit (RA008). */
export async function writeUnitEvents(ctx: Ctx, doc: { sourceTable: string; sourceId: string; businessDate: string },
  rows: readonly UnitEventRow[]): Promise<void> {
  if (rows.length === 0) return;
  await stockTx(ctx).insert(unitEvents).values(rows.map((r) => ({ ...doc, ...r })));
}

/**
 * A document's changes to units that move no stock (§5): promises, conditions, chassis numbers, and a customer's
 * vehicle taken in for service or handed back. The period lock is held first, then the units in id order.
 */
export async function postUnitEvents(ctx: Ctx, p: { sourceTable: string; sourceId: string; businessDate: string;
  changes: readonly UnitChange[] }): Promise<void> {
  await holdPeriod(ctx, p.businessDate); // §1's step 1, as every posting (auditor-2 on #216)
  await lockUnits(ctx, p.changes);
  await writeUnitEvents(ctx, p, p.changes.map((c) => ({ ...c })));
}
