// The online store's stock (M7-04, RAD-199; ADR-013 §6, RC-183). Every stock movement of a mapped item marks it dirty, in the
// movement's own transaction. A job every minute (shopifyPushJob) works out each dirty item's available quantity (on hand less
// units held, over the places in `stock.shopify_places`) and sets it at the store's location, an absolute number, so a repeat
// is safe. It clears a mark only if no movement marked the item again since it read it. With no places set, nothing is pushed.
import { channelItems, channelStockDirty, channelStockPushes, stockTx, units } from '@radcore/db/stock';
import { dec, quantityString, roundQty, sum } from '@radcore/lib-common';
import { type Ctx, type JobContract, defineJob, type JobDefinition, storedSecret, type Secrets, type Outbound, type ReadOnce } from '@radcore/lib-platform';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { SHOPIFY_LOCATION, SHOPIFY_PLACES } from './channel-marks.ts';
import { quantitiesAt } from './on-hand.ts';

/** The secret the Admin token is kept under (ADR-013 §7). */
export const SHOPIFY_ADMIN_TOKEN = 'sales.shopify_admin_token';
/** Shopify's Admin API version the push speaks; the fake answers the same paths. */
const SHOPIFY_API = '/admin/api/2025-01';
/** How the token travels: Shopify's own header, the token alone (ADR-013 §7). */
const TOKEN_CREDENTIAL = (token: string) => ({ scheme: '', token, header: 'X-Shopify-Access-Token' });

type Mark = { locationId: string; markedAt: string };
type Work = { itemId: string; variantId: string; qty: string; marks: Mark[] };
type Claimed = { location: string; work: Work[] } | null;

/** The dirty items with what to push: null when the places or the location aren't set (nothing is pushed, and the marks wait). */
async function claimStockPushes(ctx: Ctx): Promise<Claimed> {
  const places = ctx.settings.get(SHOPIFY_PLACES).split(',').filter((p) => p !== '');
  const location = ctx.settings.get(SHOPIFY_LOCATION);
  if (places.length === 0 || location === '') return null;
  const tx = stockTx(ctx);
  const rows = await tx.select({ itemId: channelStockDirty.itemId, locationId: channelStockDirty.locationId, markedAt: channelStockDirty.markedAt, variantId: channelItems.externalId })
    .from(channelStockDirty).innerJoin(channelItems, and(eq(channelItems.itemId, channelStockDirty.itemId), eq(channelItems.channel, 'shopify')))
    .orderBy(channelStockDirty.itemId, channelStockDirty.locationId).limit(400);
  const byItem = new Map<string, { variantId: string; marks: Mark[] }>();
  for (const r of rows) {
    const one = byItem.get(r.itemId) ?? { variantId: r.variantId, marks: [] };
    one.marks.push({ locationId: r.locationId, markedAt: r.markedAt });
    byItem.set(r.itemId, one);
  }
  const dirty = [...byItem.entries()].slice(0, 200);
  if (dirty.length === 0) return { location, work: [] };
  const onHand = await quantitiesAt(ctx, dirty.flatMap(([itemId]) => places.map((p) => ({ itemId, locationId: p }))));
  // Only a serialised unit can be promised to an order line (checkHeld, units.ts), so the held units are all there is to take off.
  const held = await tx.select({ itemId: units.itemId, locationId: units.locationId }).from(units)
    .where(and(inArray(units.itemId, dirty.map(([itemId]) => itemId)), isNotNull(units.promisedTo), inArray(units.locationId, places)));
  return { location, work: dirty.map(([itemId, d]) => {
    const have = sum(places.map((p) => onHand.get(`${itemId} ${p}`) ?? '0'));
    const taken = held.filter((h) => h.itemId === itemId).length;
    const left = dec(have).minus(String(taken));
    return { itemId, variantId: d.variantId, marks: d.marks, qty: roundQty(left.isNegative() ? '0' : left.toString(), 3) };
  }) };
}

/** Records one item's push: its marks go only if no movement marked them again since they were read; a failure keeps them. */
async function recordPush(ctx: Ctx, w: Work, outcome: { error: string } | null): Promise<void> {
  const tx = stockTx(ctx);
  const row = outcome === null ? { pushedQty: quantityString().parse(w.qty), error: null } : { pushedQty: null, error: outcome.error.slice(0, 300) };
  await tx.insert(channelStockPushes).values({ itemId: w.itemId, ...row }).onConflictDoUpdate({ target: channelStockPushes.itemId, set: row });
  if (outcome === null) {
    for (const m of w.marks) {
      await tx.delete(channelStockDirty).where(and(eq(channelStockDirty.itemId, w.itemId), eq(channelStockDirty.locationId, m.locationId), eq(channelStockDirty.markedAt, m.markedAt)));
    }
  }
}

export const SHOPIFY_PUSH: JobContract<object | null> = { name: 'stock.shopify-push', principal: { kind: 'system', name: 'shopify-push', permissions: [] },
  input: z.strictObject({}).nullable(), every: '* * * * *', oneAtATime: true, timeoutSeconds: 120 };

export type ShopifyPushDeps = {
  secrets: Secrets;
  /** The store's origin (`https://x.myshopify.com`) read from its setting, or null while there is none. */
  origin: (ctx: Ctx) => string | null;
  outbound: (origin: string, credential: { scheme: string; token: string }) => Outbound;
};

/** The push, in the three steps of ADR-013 §6: a transaction that decides what to push, the calls with no transaction open, and
 * a transaction per answer. A failed item keeps its mark and is tried again in a minute (the call sets an absolute number). */
export function shopifyPushJob({ secrets, origin, outbound }: ShopifyPushDeps): JobDefinition {
  return defineJob(SHOPIFY_PUSH, async (ctx) => ({ claimed: await claimStockPushes(ctx), origin: origin(ctx) }),
    { afterCommit: async ({ claimed, origin: shop }, again) => {
      if (claimed === null || claimed.work.length === 0 || shop === null) return;
      const read: ReadOnce = async (work) => {
        let out: unknown;
        await again(async (c) => { out = await work(c); });
        return out as never;
      };
      const token = await storedSecret(read, secrets, SHOPIFY_ADMIN_TOKEN);
      if (token === null) return;
      const client = outbound(shop, TOKEN_CREDENTIAL(token));
      for (const w of claimed.work) {
        const error = await pushOne(client, shop, claimed.location, w);
        if (error === RATE_LIMITED) return; // the marks stay for the next minute: a limit isn't a failure of these items
        await again((c) => recordPush(c, w, error === null ? null : { error }));
      }
    } });
}

/** One item: its inventory item from the variant, then the absolute quantity. Answers the error text, or null when it was set. */
const RATE_LIMITED = 'rate limited';
async function pushOne(client: Outbound, shop: string, location: string, w: Work): Promise<string | null> {
  if (!/^\d{1,20}$/.test(w.variantId)) return 'The variant id isn’t a number';
  try {
    const variant = await client.request(`${shop}${SHOPIFY_API}/variants/${w.variantId}.json`);
    if (variant.status === 429) return RATE_LIMITED;
    if (variant.status !== 200) return `Shopify answered ${String(variant.status)} for the variant`;
    const inventoryItem = z.object({ variant: z.object({ inventory_item_id: z.number().int().positive() }) }).safeParse(JSON.parse(variant.body.toString('utf8')));
    if (!inventoryItem.success) return 'Shopify’s answer for the variant had no inventory item';
    const set = await client.request(`${shop}${SHOPIFY_API}/inventory_levels/set.json`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: `{"location_id":${location},"inventory_item_id":${String(inventoryItem.data.variant.inventory_item_id)},"available":${dec(w.qty).floor().toFixed(0)}}` });
    if (set.status === 429) return RATE_LIMITED;
    return set.status >= 200 && set.status < 300 ? null : `Shopify answered ${String(set.status)}`;
  } catch (e) {
    return e instanceof Error ? e.message.slice(0, 200) : 'The call failed';
  }
}
