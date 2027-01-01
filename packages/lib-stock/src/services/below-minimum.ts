// Items short of their minimum quantity (D-033): what's on hand at sellable places against items.min_qty.
import { after, items, searchWords, stockTx } from '@radcore/db/stock';
import { dec, type In, LOCATION_KIND_CODES, LOCATION_KINDS, type Out, roundQty } from '@radcore/lib-common';
import { type Ctx, cursorOf, pageRows } from '@radcore/lib-platform';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import type { listBelowMinimum } from '../contract/reads.ts';
import { sellableOnHand } from './on-hand.ts';

// A franchisee's stock is sellable, but not from here, so it doesn't keep the shop's shelf filled.
const OWN_SELLABLE = LOCATION_KIND_CODES.filter((k) => LOCATION_KINDS[k].sellable && k !== 'franchisee');
const KEY = z.object({ sku: z.string(), id: z.uuid() });

// shortcut: works out every watched item on each read; keep the on-hand figure with the item when that's slow.
async function short(ctx: Ctx, search?: string, past?: z.output<typeof KEY>) {
  const watched = await stockTx(ctx).select({ itemId: items.id, sku: items.sku, skuKey: items.skuKey, name: items.name, unit: items.unit, minQty: items.minQty }).from(items)
    .where(and(isNotNull(items.minQty), eq(items.active, true), eq(items.stocked, true), searchWords([items.sku, items.name], search),
      // By where the last page ended, not which item ended it: that one may have been restocked since.
      after([items.skuKey, items.id], past && [past.sku, past.id], 'asc')))
    .orderBy(asc(items.skuKey), asc(items.id));
  const held = await sellableOnHand(ctx, watched.map((i) => i.itemId), OWN_SELLABLE);
  return watched.flatMap((i) => {
    const qty = (held.get(i.itemId) ?? []).reduce((sum, p) => sum.plus(dec(p.qty)), dec('0'));
    return qty.lt(dec(i.minQty!)) ? [{ ...i, minQty: i.minQty!, qty: roundQty(qty.toString(), 3) }] : [];
  });
}

/** GET /stock/below-minimum. */
export async function listShortItems(ctx: Ctx, input: In<typeof listBelowMinimum>): Promise<Out<typeof listBelowMinimum>> {
  const rest = await short(ctx, input.filter.search, cursorOf(KEY, input.after));
  const { page, next } = pageRows(rest.slice(0, input.limit + 1), input.limit, (i) => ({ sku: i.skuKey, id: i.itemId }));
  return { items: page.map((i) => ({ itemId: i.itemId, sku: i.sku, name: i.name, unit: i.unit, qty: i.qty, minQty: i.minQty })), next };
}

/** How many items are short, for Home. */
export const shortItemCount = async (ctx: Ctx): Promise<number> => (await short(ctx)).length;
