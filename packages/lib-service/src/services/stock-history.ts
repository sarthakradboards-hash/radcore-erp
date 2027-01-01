// An item's movement history (D-034), here because its documents are stock's, sales' and purchasing's, and lib-service is
// the lowest library that may read every side (ADR-001 §3), as the books check does.
import type { In, Out } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { purchaseStockNumbers } from '@radcore/lib-purchasing';
import { salesStockNumbers } from '@radcore/lib-sales';
import { listMovements, stockDocumentNumbers } from '@radcore/lib-stock';
import type { listStockMovements } from '@radcore/lib-stock/contract';

export async function stockHistory(ctx: Ctx, input: In<typeof listStockMovements>): Promise<Out<typeof listStockMovements>> {
  const page = await listMovements(ctx, input);
  const ids = [...new Set(page.items.map((m) => m.source.id))];
  const numbers = new Map([...await stockDocumentNumbers(ctx, ids), ...await salesStockNumbers(ctx, ids), ...await purchaseStockNumbers(ctx, ids)]);
  return { ...page, items: page.items.map((m) => ({ ...m, number: numbers.get(m.source.id) ?? null })) };
}
