// What the stock movements and the item map need of the store push (RAD-199): the marks, the settings and the status read, kept apart
// from the push itself so that marking an item doesn't reach the push's own imports (permission reach, ADR-001 §7).
import { channelStockDirty, channelStockPushes, channelItems, items, stockTx } from '@radcore/db/stock';
import { type Out } from '@radcore/lib-common';
import { defineSetting, type Ctx } from '@radcore/lib-platform';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { getChannelStockStatus } from '../contract/channel.ts';

const IDS = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(,[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*$/;
export const SHOPIFY_PLACES = defineSetting('stock.shopify_places', z.string().refine((v) => v === '' || IDS.test(v), 'Place ids, separated by commas'), '', {
  label: 'Places counted as online stock',
  description: 'The places whose stock the online store sells, as place ids separated by commas. With none, no stock is pushed to the store.',
  input: { kind: 'text' },
});
export const SHOPIFY_LOCATION = defineSetting('stock.shopify_location_id', z.string().regex(/^\d{0,20}$/, 'Digits only'), '', {
  label: 'The store’s stock location',
  description: 'The online store’s own location number, which receives the stock figures. With none, no stock is pushed.',
  input: { kind: 'text' },
});

/** A mark made again takes the database's own clock, set by the table's before-update trigger (clock_timestamp(), so each
 * statement's time differs, even inside one transaction); this value only names the column to update. */
const REMARKED = '1970-01-01T00:00:00Z';

/** Marks these places of these items for the next push, if the items are mapped to a store variant: one upsert, in (item, place)
 * order as ADR-013 §6 has it, so it can't deadlock with the push's deletes, and a mapping at the same time can't make it fail. */
export async function markStockDirty(ctx: Ctx, marks: readonly { itemId: string; locationId: string }[]): Promise<void> {
  if (marks.length === 0) return;
  const tx = stockTx(ctx);
  const mapped = await tx.select({ itemId: channelItems.itemId }).from(channelItems)
    .where(and(inArray(channelItems.itemId, [...new Set(marks.map((m) => m.itemId))]), eq(channelItems.channel, 'shopify')));
  const mappedIds = new Set(mapped.map((m) => m.itemId));
  const rows = [...new Map(marks.filter((m) => mappedIds.has(m.itemId)).map((m) => [`${m.itemId} ${m.locationId}`, { itemId: m.itemId, locationId: m.locationId }])).values()]
    .sort((a, b) => (a.itemId + a.locationId < b.itemId + b.locationId ? -1 : 1));
  if (rows.length === 0) return;
  await tx.insert(channelStockDirty).values(rows).onConflictDoUpdate({ target: [channelStockDirty.itemId, channelStockDirty.locationId], set: { markedAt: REMARKED } });
}

/** An item just mapped: every place counted as online stock is marked, so its first number goes at the next push. */
export const markMapped = (ctx: Ctx, itemId: string) =>
  markStockDirty(ctx, ctx.settings.get(SHOPIFY_PLACES).split(',').filter((p) => p !== '').map((locationId) => ({ itemId, locationId })));

/** GET /stock/channel-stock (integrations:manage): the last push, and the items whose last push failed. */
export async function channelStockStatusNow(ctx: Ctx): Promise<Out<typeof getChannelStockStatus>> {
  const rows = await stockTx(ctx).select({ itemId: channelStockPushes.itemId, sku: items.sku, name: items.name, error: channelStockPushes.error, at: channelStockPushes.updatedAt })
    .from(channelStockPushes).innerJoin(items, eq(items.id, channelStockPushes.itemId)).orderBy(desc(channelStockPushes.updatedAt)).limit(500);
  const ok = rows.filter((r) => r.error === null).map((r) => r.at.getTime());
  const failed = rows.flatMap((r) => (r.error === null ? [] : [{ itemId: r.itemId, sku: r.sku, name: r.name, error: r.error, at: r.at.toISOString() }])).slice(0, 50);
  return { lastPushAt: ok.length === 0 ? null : new Date(Math.max(...ok)).toISOString(), failed };
}
