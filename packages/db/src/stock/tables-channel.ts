// An online store's variants and the items they are (M7-02, RAD-197; ADR-013 §5). A variant is noted the first time an
// order names it, unmapped (`item_id` null); a person with integrations:manage maps it. A match by SKU is proposed on the
// screen and never taken on its own (RC-141).
import { sql } from 'drizzle-orm';
import { check, index, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, qty, radcoreTable } from '../columns.ts';
import { items, locations } from './tables.ts';

export const channelItems = radcoreTable('channel_items', {
  id: id(),
  channel: text().notNull(),
  externalId: boundedText({ max: 40 }).notNull(),
  sku: boundedText({ max: 64 }),
  title: boundedText({ max: 200 }).notNull(),
  itemId: uuid().references(() => items.id, { onDelete: 'restrict' }),
}, (t) => [
  uniqueIndex('ux_channel_items_external').on(t.channel, t.externalId),
  index('ix_channel_items_item').on(t.itemId),
  check('ck_channel_items_channel', sql`${t.channel} in ('shopify')`),
]);

/** An item's place where stock moved since the item was last pushed to the store (M7-04, RAD-199; ADR-013 §6). One row per item
 * and place, however many movements: the push job reads it, and clears it only if its `marked_at` is still the one it read (the
 * row is made again, with a new time, by the next movement). */
export const channelStockDirty = radcoreTable('channel_stock_dirty', {
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  markedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.itemId, t.locationId] }), index('ix_channel_stock_dirty_location').on(t.locationId)]);

/** What the last push of an item to the store was: the quantity set, or the error that stopped it (RC-183). The newest of
 * its updated_at is "the last push" on the Integrations screen. */
export const channelStockPushes = radcoreTable('channel_stock_pushes', {
  itemId: uuid().primaryKey().references(() => items.id, { onDelete: 'restrict' }),
  pushedQty: qty(),
  error: boundedText({ max: 300 }),
}, (t) => [check('ck_channel_stock_pushes_outcome', sql`(${t.pushedQty} is null) <> (${t.error} is null)`)]);
