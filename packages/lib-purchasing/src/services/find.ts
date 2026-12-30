// Search across the app (RAD-261): purchase orders by number, and bills by ours or the supplier's, within the person's scope (E7).
import { purchaseBills, purchaseOrders, purchasingTx, searchWords } from '@radcore/db/purchasing';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, desc } from 'drizzle-orm';

type Found = { id: string; title: string; detail: string | null };

/** At most `limit` of each, newest first; none for someone without purchasing:read. A bill shows both numbers once it has ours. */
export async function findPurchaseDocuments(ctx: Ctx, text: string, limit: number): Promise<{ orders: Found[]; bills: Found[] }> {
  const byBill = searchWords([purchaseBills.number, purchaseBills.supplierInvoiceNumber], text);
  if (byBill === undefined || !ctx.can('purchasing:read')) return { orders: [], bills: [] };
  const tx = purchasingTx(ctx);
  const [orders, bills] = await Promise.all([
    tx.select({ id: purchaseOrders.id, title: purchaseOrders.number, detail: purchaseOrders.status }).from(purchaseOrders)
      .where(and(searchWords([purchaseOrders.number], text), listScope(ctx, 'purchasing:read', purchaseOrders.createdBy)))
      .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders.id)).limit(limit),
    tx.select({ id: purchaseBills.id, number: purchaseBills.number, theirs: purchaseBills.supplierInvoiceNumber, detail: purchaseBills.status })
      .from(purchaseBills).where(and(byBill, listScope(ctx, 'purchasing:read', purchaseBills.createdBy)))
      .orderBy(desc(purchaseBills.createdAt), desc(purchaseBills.id)).limit(limit)]);
  return { orders: orders.flatMap((r) => (r.title === null ? [] : [{ ...r, title: r.title }])),
    bills: bills.map((r) => ({ id: r.id, title: r.number === null ? r.theirs : `${r.number} · ${r.theirs}`, detail: r.detail })) };
}
