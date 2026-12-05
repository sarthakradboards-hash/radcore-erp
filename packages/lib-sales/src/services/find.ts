// Search across the app (RAD-208): the invoices and quotes whose number matches, within the person's scope as their lists are (E7).
import { invoices, salesQuotes, salesTx, searchWords } from '@radcore/db/sales';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, desc } from 'drizzle-orm';

type Found = { id: string; title: string; detail: string | null };

/** At most `limit` of each, newest first; none for someone without sales:read. A draft has no number yet, so it isn't found.
 * shortcut: ILIKE on the number reads the table, as no trigram index covers it; add one when invoices pass a hundred thousand. */
export async function findSalesDocuments(ctx: Ctx, text: string, limit: number): Promise<{ invoices: Found[]; quotes: Found[] }> {
  const byInvoice = searchWords([invoices.number], text);
  const byQuote = searchWords([salesQuotes.number], text);
  if (byInvoice === undefined || byQuote === undefined || !ctx.can('sales:read')) return { invoices: [], quotes: [] };
  const tx = salesTx(ctx);
  const [i, q] = await Promise.all([
    tx.select({ id: invoices.id, title: invoices.number, detail: invoices.status }).from(invoices)
      .where(and(byInvoice, listScope(ctx, 'sales:read', invoices.owner))).orderBy(desc(invoices.createdAt), desc(invoices.id)).limit(limit),
    tx.select({ id: salesQuotes.id, title: salesQuotes.number, detail: salesQuotes.status }).from(salesQuotes)
      .where(and(byQuote, listScope(ctx, 'sales:read', salesQuotes.createdBy))).orderBy(desc(salesQuotes.createdAt), desc(salesQuotes.id)).limit(limit)]);
  const named = (rows: { id: string; title: string | null; detail: string | null }[]): Found[] => rows.flatMap((r) => (r.title === null ? [] : [{ ...r, title: r.title }]));
  return { invoices: named(i), quotes: named(q) };
}
