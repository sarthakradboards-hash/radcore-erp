// Search across the app (RAD-208): the items whose name or SKU match, or whose barcode is the text typed; and the units
// whose serial or chassis number holds it (RAD-273).
import { escapeLike, items, searchWords, stockTx, units } from '@radcore/db/stock';
import type { Ctx } from '@radcore/lib-platform';
import { asc, eq, inArray, like, or } from 'drizzle-orm';
import { chassisKey, serialKey, unitsWrittenLike } from '../engine/units.ts';

/** At most `limit` items, for the search box; none for someone without items:read. */
export async function findItems(ctx: Ctx, text: string, limit: number): Promise<{ id: string; title: string; detail: string | null }[]> {
  const words = searchWords([items.name, items.sku], text);
  if (words === undefined || !ctx.can('items:read')) return [];
  return stockTx(ctx).select({ id: items.id, title: items.name, detail: items.sku }).from(items)
    .where(or(words, eq(items.barcodeKey, text.trim().toUpperCase()))).orderBy(asc(items.name), asc(items.id)).limit(limit);
}

/** At most `limit` units whose serial or chassis number holds the text anywhere (callers often read out only the last
 * digits); none without stock:read, or for fewer than 3 characters. The detail never names a customer: it can't be masked.
 * shortcut: LIKE reads the table; add a trigram index when units pass a hundred thousand. */
export async function findUnits(ctx: Ctx, text: string, limit: number): Promise<{ id: string; title: string; detail: string }[]> {
  const [serial, chassis] = [serialKey(text), chassisKey(text)];
  if (serial.length < 3 || !ctx.can('stock:read')) return [];
  const bare = chassis.length < 3 ? [] : await unitsWrittenLike(ctx, chassis, true);
  const rows = await stockTx(ctx).select({ id: units.id, title: units.serialNo, item: items.name, chassisNo: units.chassisNo }).from(units)
    .innerJoin(items, eq(items.id, units.itemId))
    .where(or(like(units.serialKey, `%${escapeLike(serial)}%`),
      inArray(units.id, bare), chassis.length < 3 ? undefined : like(units.chassisKey, `%${escapeLike(chassis)}%`)))
    .orderBy(asc(units.serialKey), asc(units.id)).limit(limit);
  return rows.map((r) => ({ id: r.id, title: r.title, detail: r.chassisNo === null ? r.item : `${r.item} · ${r.chassisNo}` }));
}
