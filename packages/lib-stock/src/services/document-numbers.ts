// The numbers of this module's documents that move stock, for an item's movement history (D-034). Ids are unique across
// tables, so the caller needn't say which is which. Only a document the person may see is named (E7).
import { jobWorkChallans, jobWorkReceipts, openingBalances, stockAdjustments, stockCounts, stockTransfers, stockTx } from '@radcore/db/stock';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, inArray } from 'drizzle-orm';

export async function stockDocumentNumbers(ctx: Ctx, ids: readonly string[]): Promise<[string, string | null][]> {
  if (ids.length === 0 || !ctx.can('stock:read')) return [];
  const tx = stockTx(ctx);
  const rows = await Promise.all([
    tx.select({ id: stockTransfers.id, number: stockTransfers.number }).from(stockTransfers).where(and(inArray(stockTransfers.id, [...ids]), listScope(ctx, 'stock:read', stockTransfers.createdBy))),
    tx.select({ id: stockCounts.id, number: stockCounts.number }).from(stockCounts).where(and(inArray(stockCounts.id, [...ids]), listScope(ctx, 'stock:read', stockCounts.createdBy))),
    tx.select({ id: stockAdjustments.id, number: stockAdjustments.number }).from(stockAdjustments).where(and(inArray(stockAdjustments.id, [...ids]), listScope(ctx, 'stock:read', stockAdjustments.createdBy))),
    tx.select({ id: jobWorkChallans.id, number: jobWorkChallans.number }).from(jobWorkChallans).where(and(inArray(jobWorkChallans.id, [...ids]), listScope(ctx, 'stock:read', jobWorkChallans.createdBy))),
    tx.select({ id: jobWorkReceipts.id, number: jobWorkReceipts.number }).from(jobWorkReceipts).where(and(inArray(jobWorkReceipts.id, [...ids]), listScope(ctx, 'stock:read', jobWorkReceipts.createdBy))),
    // Opening documents are read with reports:read, as their list is.
    ctx.can('reports:read') ? tx.select({ id: openingBalances.id, number: openingBalances.number }).from(openingBalances).where(and(inArray(openingBalances.id, [...ids]), listScope(ctx, 'reports:read', openingBalances.createdBy))) : []]);
  return rows.flat().map((r) => [r.id, r.number]);
}
