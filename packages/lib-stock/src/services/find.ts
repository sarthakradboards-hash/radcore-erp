// Search across the app (RAD-208): the items whose name or SKU match, or whose barcode is the text typed.
import { items, searchWords, stockTx } from '@radcore/db/stock';
import type { Ctx } from '@radcore/lib-platform';
import { asc, eq, or } from 'drizzle-orm';

/** At most `limit` items, for the search box; none for someone without items:read. */
export async function findItems(ctx: Ctx, text: string, limit: number): Promise<{ id: string; title: string; detail: string | null }[]> {
  const words = searchWords([items.name, items.sku], text);
  if (words === undefined || !ctx.can('items:read')) return [];
  return stockTx(ctx).select({ id: items.id, title: items.name, detail: items.sku }).from(items)
    .where(or(words, eq(items.barcodeKey, text.trim().toUpperCase()))).orderBy(asc(items.name), asc(items.id)).limit(limit);
}
