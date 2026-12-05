// The online store's item map (M7-02, RAD-197; ADR-013 §5). A variant is noted when an order first names it, unmapped; a
// person maps it. lib-sales reads the map through noteChannelVariants and holds an order whose variant has no item.
import { channelItems, items, stockTx } from '@radcore/db/stock';
import type { Out } from '@radcore/lib-common';
import { AppError, type Ctx, found } from '@radcore/lib-platform';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { markMapped } from './channel-marks.ts';
import type { listChannelItems, mapChannelItem } from '../contract/channel.ts';

export type Variant = { externalId: string; sku: string | null; title: string };

/** Notes each variant of a channel and answers its item's id, or null while it's unmapped. */
export async function noteChannelVariants(ctx: Ctx, channel: 'shopify', variants: readonly Variant[]): Promise<ReadonlyMap<string, string | null>> {
  const tx = stockTx(ctx);
  if (variants.length > 0) {
    await tx.insert(channelItems).values(variants.map((v) => ({ channel, externalId: v.externalId, sku: v.sku, title: v.title })))
      .onConflictDoNothing({ target: [channelItems.channel, channelItems.externalId] });
  }
  const rows = await tx.select({ externalId: channelItems.externalId, itemId: channelItems.itemId }).from(channelItems)
    .where(and(eq(channelItems.channel, channel), inArray(channelItems.externalId, variants.map((v) => v.externalId))));
  return new Map(rows.map((r) => [r.externalId, r.itemId]));
}

/** GET /stock/channel-items (integrations:manage). */
export async function listChannelItemsNow(ctx: Ctx): Promise<Out<typeof listChannelItems>> {
  const tx = stockTx(ctx);
  const newest = await tx.select({ id: channelItems.id, externalId: channelItems.externalId, sku: channelItems.sku, title: channelItems.title,
    itemId: channelItems.itemId }).from(channelItems)
    .orderBy(desc(channelItems.createdAt), desc(channelItems.id)).limit(200);
  // Unmapped first (the sort is stable, so each group stays newest first).
  const rows = newest.toSorted((a, b) => Number(a.itemId !== null) - Number(b.itemId !== null));
  const skus = rows.flatMap((r) => (r.itemId === null && r.sku !== null ? [r.sku.toUpperCase()] : []));
  const wanted = await tx.select({ id: items.id, sku: items.sku, name: items.name, skuKey: items.skuKey }).from(items)
    .where(inArray(items.id, rows.flatMap((r) => (r.itemId === null ? [] : [r.itemId]))));
  const proposed = skus.length === 0 ? [] : await tx.select({ id: items.id, sku: items.sku, name: items.name, skuKey: items.skuKey }).from(items)
    .where(inArray(items.skuKey, skus));
  const mapped = new Map(wanted.map((i) => [i.id, i]));
  const bySku = new Map(proposed.map((i) => [i.skuKey, i]));
  const ref = (i: { id: string; sku: string; name: string } | undefined) => (i === undefined ? null : { id: i.id, sku: i.sku, name: i.name });
  return { items: rows.map((r) => ({ id: r.id, externalId: r.externalId, sku: r.sku, title: r.title,
    item: ref(r.itemId === null ? undefined : mapped.get(r.itemId)), proposal: r.itemId === null && r.sku !== null ? ref(bySku.get(r.sku.toUpperCase())) : null })) };
}

/** PUT /stock/channel-items/:id (integrations:manage). */
export async function mapChannelItemNow(ctx: Ctx, { id, itemId }: { id: string; itemId: string | null }): Promise<Out<typeof mapChannelItem>> {
  const tx = stockTx(ctx);
  if (itemId !== null && (await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId))).length === 0) {
    throw new AppError('unknown_item', 'There is no such item', [{ path: ['itemId'], code: 'unknown', message: 'Choose an item' }]);
  }
  await found(tx.update(channelItems).set({ itemId }).where(eq(channelItems.id, id)).returning({ id: channelItems.id }), 'There is no such variant');
  if (itemId !== null) await markMapped(ctx, itemId); // its stock goes to the store at the next push
  return {};
}
