// The numbers of this module's documents that move stock, for an item's movement history (D-034). Ids are unique across
// tables, so the caller needn't say which is which. Only a document the person may see is named (E7).
import { goodsReceipts, purchasingTx, supplierReturns } from '@radcore/db/purchasing';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, inArray } from 'drizzle-orm';

export async function purchaseStockNumbers(ctx: Ctx, ids: readonly string[]): Promise<[string, string | null][]> {
  if (ids.length === 0 || !ctx.can('purchasing:read')) return [];
  const tx = purchasingTx(ctx);
  const rows = await Promise.all([
    tx.select({ id: goodsReceipts.id, number: goodsReceipts.number }).from(goodsReceipts).where(and(inArray(goodsReceipts.id, [...ids]), listScope(ctx, 'purchasing:read', goodsReceipts.createdBy))),
    tx.select({ id: supplierReturns.id, number: supplierReturns.number }).from(supplierReturns).where(and(inArray(supplierReturns.id, [...ids]), listScope(ctx, 'purchasing:read', supplierReturns.createdBy)))]);
  return rows.flat().map((r) => [r.id, r.number]);
}
