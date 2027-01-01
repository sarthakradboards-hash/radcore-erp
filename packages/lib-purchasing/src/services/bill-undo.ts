// A cancelled supplier bill's price difference, taken back (ADR-008 §7; D-105 for serialised units). Beside
// bill-post.ts, which posts and cancels the bill.
import { postEntry, type JournalLine } from '@radcore/lib-accounts';
import { dec, roundMoney, type Decimal } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { holdStock, postStock, quantitiesAt, revaluedUnits, revaluesOf, sellableOnHand, type StockRevalue } from '@radcore/lib-stock';
import { signed, spread, zero } from './shared.ts';

const SOURCE = 'purchase_bills';

/**
 * A cancelled bill's price difference, taken back as things stand now (the architect on RAD-138, ADR-008 §7): its entry
 * is mirrored whole, so the Cost of Goods Sold part comes back from there; its stock part comes back by ADR-006 §4's
 * split, from the places still holding the item (the sellable ones, and a rejects place it revalued), by quantity, and
 * from Cost of Goods Sold for what's gone. A serialised item's comes back off the very units the bill changed, those
 * still ours, each by its own amount (D-105). No position at quantity 0 is revalued (0044). A `revaluation` entry moves the
 * mirror's stock lines to where the value really comes back from, so each position's movements and lines still agree
 * (RA007).
 */
export async function undoDifference<T>(ctx: Ctx, b: { id: string }, lines: readonly { itemId: string | null; revaluedQty: string | null }[],
  businessDate: string, mirror: () => Promise<T>): Promise<T> {
  const original = await revaluesOf(ctx, SOURCE, b.id);
  if (original.length === 0) return mirror();
  const items = [...new Set(original.map((r) => r.itemId))];
  const seen = await sellableOnHand(ctx, items);
  const changed = await revaluedUnits(ctx, SOURCE, b.id);
  const sellableAt = (itemId: string) => new Set((seen.get(itemId) ?? []).map((p) => p.locationId));
  // The rejects places it revalued count while they still hold the item.
  const others = original.filter((r) => !sellableAt(r.itemId).has(r.locationId)).map((r) => ({ itemId: r.itemId, locationId: r.locationId }));
  const positions = [...items.flatMap((itemId) => (seen.get(itemId) ?? []).map((p) => ({ itemId, locationId: p.locationId }))), ...others,
    ...changed.flatMap((u) => (u.locationId === null ? [] : [{ itemId: u.itemId, locationId: u.locationId, serials: [u.serialNo] }]))];
  await holdStock(ctx, positions);
  const held = new Set(positions.map((p) => `${p.itemId} ${p.locationId}`));
  const mirrored = await mirror();
  const [on, there] = [await sellableOnHand(ctx, items), await quantitiesAt(ctx, others)];
  const revalues: StockRevalue[] = [];
  // Read again under the locks: one that has gone, or moved to a place not held, counts as gone.
  const now = changed.length === 0 ? [] : await revaluedUnits(ctx, SOURCE, b.id);
  const byPlace = new Map<string, typeof now>();
  for (const u of now) {
    const key = `${u.itemId} ${u.locationId ?? ''}`;
    if (held.has(key)) byPlace.set(key, [...(byPlace.get(key) ?? []), u]);
  }
  for (const own of byPlace.values()) {
    const [first] = own;
    if (first?.locationId == null) continue;
    const units = own.map((u) => ({ serialNo: u.serialNo, value: roundMoney(dec(u.value).negated()) }));
    revalues.push({ itemId: first.itemId, locationId: first.locationId, units,
      value: roundMoney(units.reduce((t, u) => t.plus(dec(u.value)), zero())) });
  }
  for (const itemId of items.filter((i) => !changed.some((u) => u.itemId === i))) {
    const share = original.filter((r) => r.itemId === itemId).reduce((t, r) => t.plus(dec(r.value)), zero());
    const covered = lines.reduce((t, l) => (l.itemId === itemId ? t.plus(dec(l.revaluedQty ?? '0')) : t), zero());
    const sellable = sellableAt(itemId);
    const places = [...(on.get(itemId) ?? []).filter((p) => sellable.has(p.locationId)).map((p) => ({ locationId: p.locationId, qty: dec(p.qty) })),
      ...others.filter((o) => o.itemId === itemId).map((o) => ({ locationId: o.locationId, qty: dec(there.get(`${itemId} ${o.locationId}`) ?? '0') }))]
      .filter((p) => p.qty.gt(0));
    const total = places.reduce((t, p) => t.plus(p.qty), zero());
    const back = total.gte(covered) ? share : total.gt(0) ? dec(roundMoney(share.times(total).div(covered))) : zero();
    for (const [i, part] of spread(back, places.map((p) => p.qty)).entries()) {
      if (!part.isZero()) revalues.push({ itemId, locationId: places[i]?.locationId ?? '', value: roundMoney(part.negated()) });
    }
  }
  const moved = revalues.length === 0 ? [] : await postStock(ctx, { sourceTable: SOURCE, sourceId: b.id, businessDate, revalues });
  // What didn't come back from stock comes back from Cost of Goods Sold.
  const cogs = [...original, ...moved].reduce((t, r) => t.plus(dec(r.value)), zero());
  // Per position: the mirror credited what posting debited, so put that back and take off what really came back.
  const net = new Map<string, { itemId: string; locationId: string; value: Decimal }>();
  const at = (itemId: string, locationId: string, v: Decimal) => {
    const key = `${itemId} ${locationId}`;
    net.set(key, { itemId, locationId, value: (net.get(key)?.value ?? zero()).plus(v) });
  };
  for (const r of original) at(r.itemId, r.locationId, dec(r.value));
  for (const m of moved) at(m.itemId, m.locationId, dec(m.value));
  const entryLines = [...[...net.values()].flatMap((p) => signed({ system: 'stock' }, p.value, { itemId: p.itemId, locationId: p.locationId })),
    ...signed({ system: 'cogs' }, cogs.negated())];
  if (entryLines.length > 0) {
    await postEntry(ctx, { kind: 'revaluation', businessDate, source: { table: SOURCE, id: b.id }, lines: entryLines });
  }
  return mirrored;
}
