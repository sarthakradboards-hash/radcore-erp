// What an issue of stock without serials is valued at (ADR-006 §4): the position it's read from, the estimate a delivery
// below zero takes, and the item's purchase price behind it. Beside stock.ts, which posts the movements.
import { items, stockMovements, stockTx } from '@radcore/db/stock';
import type { Money, Quantity } from '@radcore/lib-common';
import { dec } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, sum } from 'drizzle-orm';
import { averageIssue, estimatedIssue, lowestFrom, position } from './valuation.ts';

/** An item's movements at a location, summed by business date and direction, oldest first. */
export async function byDate(ctx: Ctx, itemId: string, locationId: string) {
  return stockTx(ctx).select({ date: stockMovements.businessDate, direction: stockMovements.direction,
    qty: sum(stockMovements.qty), value: sum(stockMovements.value) }).from(stockMovements)
    .where(and(eq(stockMovements.itemId, itemId), eq(stockMovements.locationId, locationId)))
    .groupBy(stockMovements.businessDate, stockMovements.direction).orderBy(asc(stockMovements.businessDate));
}

/** The location's last `in` rate for the item: negative stock's estimate (§4). A transfer in carries no rate, so its
 * value over its quantity stands for one, and a location stocked only by transfers still has an estimate. Where the
 * location has had none, the item's purchase price (§4, the architect on RAD-144); with neither, no estimate. */
async function estimate(ctx: Ctx, itemId: string, locationId: string): Promise<string | undefined> {
  const [row] = await stockTx(ctx).select({ rate: stockMovements.rate, qty: stockMovements.qty, value: stockMovements.value })
    .from(stockMovements)
    .where(and(eq(stockMovements.itemId, itemId), eq(stockMovements.locationId, locationId), eq(stockMovements.direction, 'in')))
    .orderBy(desc(stockMovements.postedAt), desc(stockMovements.id)).limit(1);
  if (row === undefined) return purchasePriceOf(ctx, itemId);
  return row.rate ?? dec(row.value).div(dec(row.qty)).toFixed();
}

/** The item's purchase price, the last fallback for a rate to value goods at (§4), if it has one. */
export async function purchasePriceOf(ctx: Ctx, itemId: string): Promise<string | undefined> {
  const [item] = await stockTx(ctx).select({ price: items.purchasePrice }).from(items).where(eq(items.id, itemId)).limit(1);
  return item?.price ?? undefined;
}

/** An issue's value (§4): all of what's on hand when it empties the location, else round(V × q / Q, 2). A delivery in
 * negative-stock mode may go further: what's there at its value, the rest at the estimate. Any other issue is held to
 * the lowest running quantity from its date onward, so a back-dated one can't make a later day negative. The arithmetic
 * is valuation.ts's; this reads the position and, only when it's needed, the estimate. */
export async function issueValue(ctx: Ctx, itemId: string, locationId: string, qty: Quantity, date: string, negative: boolean): Promise<Money> {
  const rows = await byDate(ctx, itemId, locationId);
  const on = position(rows);
  if (negative && dec(qty).gt(on.qty)) return estimatedIssue(on, qty, await estimate(ctx, itemId, locationId));
  return averageIssue(on, qty, negative ? on.qty : lowestFrom(rows, date), date); // a delivery that may go below zero needs no later day's cover
}
