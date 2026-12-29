// Search across the app (RAD-208): the sales documents whose number matches, within the person's scope as their lists are (E7).
import { deliveries, invoices, salesOrders, salesQuotes, salesTx, searchWords } from '@radcore/db/sales';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, desc } from 'drizzle-orm';

type Found = { id: string; title: string; detail: string | null };

/** At most `limit` of each kind, newest first; none for someone without sales:read. A draft has no number yet, so it isn't found.
 * shortcut: ILIKE on the number reads the table, as no trigram index covers it; add one when invoices pass a hundred thousand. */
export async function findSalesDocuments(ctx: Ctx, text: string, limit: number): Promise<{ invoices: Found[]; quotes: Found[]; orders: Found[]; deliveries: Found[] }> {
  if (searchWords([invoices.number], text) === undefined || !ctx.can('sales:read')) return { invoices: [], quotes: [], orders: [], deliveries: [] };
  const tx = salesTx(ctx);
  const find = async (t: typeof invoices | typeof salesQuotes | typeof salesOrders | typeof deliveries, owner: typeof invoices.owner | typeof salesQuotes.createdBy) => {
    const rows = await tx.select({ id: t.id, title: t.number, detail: t.status }).from(t)
      .where(and(searchWords([t.number], text), listScope(ctx, 'sales:read', owner))).orderBy(desc(t.createdAt), desc(t.id)).limit(limit);
    return rows.flatMap((r) => (r.title === null ? [] : [{ ...r, title: r.title }]));
  };
  const [i, q, o, d] = await Promise.all([find(invoices, invoices.owner), find(salesQuotes, salesQuotes.createdBy),
    find(salesOrders, salesOrders.createdBy), find(deliveries, deliveries.owner)]);
  return { invoices: i, quotes: q, orders: o, deliveries: d };
}
