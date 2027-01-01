// Items short of their minimum quantity (D-033): what's on hand at sellable places against items.min_qty.
import { items, searchWords, stockTx } from '@radcore/db/stock';
import { dec, type In, LOCATION_KIND_CODES, LOCATION_KINDS, type Out, roundQty } from '@radcore/lib-common';
import { type Ctx, cursorOf, pageRows } from '@radcore/lib-platform';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import type { listBelowMinimum } from '../contract/reads.ts';
import { sellableOnHand } from './on-hand.ts';

// A franchisee's stock is sellable, but not from here, so it doesn't keep the shop's shelf filled.
const OWN_SELLABLE = LOCATION_KIND_CODES.filter((k) => LOCATION_KINDS[k].sellable && k !== 'franchisee');
const KEY = z.object({ id: z.uuid() });

// shortcut: works out every watched item on each read; keep the on-hand figure with the item when that's slow.
async function short(ctx: Ctx, search?: string) {
  const watched = await stockTx(ctx).select({ itemId: items.id, sku: items.sku, name: items.name, unit: items.unit, minQty: items.minQty }).from(items)
    .where(and(isNotNull(items.minQty), eq(items.active, true), eq(items.stocked, true), searchWords([items.sku, items.name], search)))
    .orderBy(asc(items.skuKey), asc(items.id));
  const held = await sellableOnHand(ctx, watched.map((i) => i.itemId), OWN_SELLABLE);
  return watched.flatMap((i) => {
    const qty = (held.get(i.itemId) ?? []).reduce((sum, p) => sum.plus(dec(p.qty)), dec('0'));
    return qty.lt(dec(i.minQty!)) ? [{ ...i, minQty: i.minQty!, qty: roundQty(qty.toString(), 3) }] : [];
  });
}

/** GET /stock/below-minimum. */
export async function listShortItems(ctx: Ctx, input: In<typeof listBelowMinimum>): Promise<Out<typeof listBelowMinimum>> {
  const all = await short(ctx, input.filter.search);
  const key = cursorOf(KEY, input.after);
  const from = key === undefined ? 0 : all.findIndex((i) => i.itemId === key.id) + 1;
  const { page, next } = pageRows(all.slice(from, from + input.limit + 1), input.limit, (i) => ({ id: i.itemId }));
  return { items: page, next };
}

/** How many items are short, for Home. */
export const shortItemCount = async (ctx: Ctx): Promise<number> => (await short(ctx)).length;
