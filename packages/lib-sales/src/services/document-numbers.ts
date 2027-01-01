// The numbers of this module's documents that move stock, for an item's movement history (D-034). Ids are unique across
// tables, so the caller needn't say which is which. Only a document the person may see is named (E7).
import { creditNotes, deliveries, deliveryReturns, salesTx } from '@radcore/db/sales';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, inArray } from 'drizzle-orm';

export async function salesStockNumbers(ctx: Ctx, ids: readonly string[]): Promise<[string, string | null][]> {
  if (ids.length === 0 || !ctx.can('sales:read')) return [];
  const tx = salesTx(ctx);
  const rows = await Promise.all([
    tx.select({ id: deliveries.id, number: deliveries.number }).from(deliveries).where(and(inArray(deliveries.id, [...ids]), listScope(ctx, 'sales:read', deliveries.owner))),
    tx.select({ id: deliveryReturns.id, number: deliveryReturns.number }).from(deliveryReturns).where(and(inArray(deliveryReturns.id, [...ids]), listScope(ctx, 'sales:read', deliveryReturns.owner))),
    tx.select({ id: creditNotes.id, number: creditNotes.number }).from(creditNotes).where(and(inArray(creditNotes.id, [...ids]), listScope(ctx, 'sales:read', creditNotes.owner)))]);
  return rows.flat().map((r) => [r.id, r.number]);
}
