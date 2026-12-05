// The online store's item map (M7-02, RAD-197; ADR-013 §5), re-exported by contract.ts: each variant an order has named, and
// the item a person says it is. A match by SKU is proposed, never taken (RC-141).
import { idString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const itemRef = z.object({ id: idString(), sku: z.string(), name: z.string() });

/** GET /stock/channel-items (integrations:manage): the store's variants, unmapped first, each with the item it's mapped to
 * or the one its SKU matches, proposed. The newest 200. */
export const listChannelItems = sessionContract('GET', '/stock/channel-items', 'integrations:manage', {
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), externalId: z.string(), sku: z.string().nullable(), title: z.string(),
    item: itemRef.nullable(), proposal: itemRef.nullable() })) }),
});

/** GET /stock/channel-stock (integrations:manage): when stock was last pushed to the store, and the items whose last push failed. */
export const getChannelStockStatus = sessionContract('GET', '/stock/channel-stock', 'integrations:manage', {
  input: z.object({}),
  output: z.object({ lastPushAt: z.iso.datetime().nullable(), failed: z.array(z.object({ itemId: idString(), sku: z.string(), name: z.string(), error: z.string(), at: z.iso.datetime() })) }),
});

/** PUT /stock/channel-items/:id (integrations:manage): maps the variant to an item, or unmaps it with null. */
export const mapChannelItem = sessionContract('PUT', '/stock/channel-items/:id', 'integrations:manage', {
  input: z.object({ id: idString(), itemId: idString().nullable() }), output: z.object({}), errors: ['unknown_item'],
});
