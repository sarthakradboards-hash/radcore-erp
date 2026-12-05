// What the stock movements and the item map need of the store push (RAD-199): the marks, the settings and the status read, kept apart
// from the push itself so that marking an item doesn't reach the push's own imports (permission reach, ADR-001 §7).
import { channelStockDirty, channelStockPushes, channelItems, stockTx } from '@radcore/db/stock';
import { type Out } from '@radcore/lib-common';
import { defineSetting, type Ctx } from '@radcore/lib-platform';
import { and, eq, inArray } from 'drizzle-orm';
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

/** Marks these places of these items for the next push, if the items are mapped to a store variant: the row is made again, so its time is new. */
export async function markStockDirty(ctx: Ctx, marks: readonly { itemId: string; locationId: string }[]): Promise<void> {
  if (marks.length === 0) return;
  const tx = stockTx(ctx);
  const mapped = await tx.select({ itemId: channelItems.itemId }).from(channelItems)
    .where(and(inArray(channelItems.itemId, [...new Set(marks.map((m) => m.itemId))]), eq(channelItems.channel, 'shopify')));
  const mappedIds = new Set(mapped.map((m) => m.itemId));
  const rows = [...new Map(marks.filter((m) => mappedIds.has(m.itemId)).map((m) => [`${m.itemId} ${m.locationId}`, m])).values()]
    .sort((a, b) => (a.itemId + a.locationId < b.itemId + b.locationId ? -1 : 1));
  if (rows.length === 0) return;
  for (const r of rows) await tx.delete(channelStockDirty).where(and(eq(channelStockDirty.itemId, r.itemId), eq(channelStockDirty.locationId, r.locationId)));
  await tx.insert(channelStockDirty).values(rows);
}

/** An item just mapped: every place counted as online stock is marked, so its first number goes at the next push. */
export const markMapped = (ctx: Ctx, itemId: string) =>
  markStockDirty(ctx, ctx.settings.get(SHOPIFY_PLACES).split(',').filter((p) => p !== '').map((locationId) => ({ itemId, locationId })));

/** GET /stock/channel-stock (integrations:manage): the last push, and the items whose last push failed. */
export async function channelStockStatusNow(ctx: Ctx): Promise<Out<typeof getChannelStockStatus>> {
  const rows = await stockTx(ctx).select({ itemId: channelStockPushes.itemId, error: channelStockPushes.error, at: channelStockPushes.updatedAt })
    .from(channelStockPushes);
  const ok = rows.filter((r) => r.error === null).map((r) => r.at.getTime());
  const failed = rows.flatMap((r) => (r.error === null ? [] : [{ itemId: r.itemId, error: r.error, at: r.at.toISOString() }]));
  return { lastPushAt: ok.length === 0 ? null : new Date(Math.max(...ok)).toISOString(), failed };
}
