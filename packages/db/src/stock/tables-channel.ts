// An online store's variants and the items they are (M7-02, RAD-197; ADR-013 §5). A variant is noted the first time an
// order names it, unmapped (`item_id` null); a person with integrations:manage maps it. A match by SKU is proposed on the
// screen and never taken on its own (RC-141).
import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { items } from './tables.ts';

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
