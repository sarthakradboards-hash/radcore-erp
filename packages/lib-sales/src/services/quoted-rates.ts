// The quoted price is honoured (RAD-278, D-075): a line from the order's quote is judged against the lower of the list
// rate on the order's date and on the quote's day, if the order was made while the quote was valid. The quote's day is its
// date, or the day its lines were entered if later (a rewrite replaces them), so neither a back-dated quote nor an old
// draft rewritten reaches an old price.
import { salesQuoteLines, salesQuotes, salesTx } from '@radcore/db/sales';
import { dec, indiaDate } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { asc, eq } from 'drizzle-orm';
import { amountsOf } from './document-amounts.ts';
import { listRateBeforeTax, netRate } from './document-rules.ts';
import { listRatesOf, type ListRate } from './party-price-lists.ts';

type Line = { itemId: string; qty: string; rate: string; discountPercent: string };
/** The quote an order came from, and the India day the order was made. */
export type FromQuote = Readonly<{ id: string; madeOn: string }>;

/** For each order line, whether a quote line covers it: the same item, a price after discount no lower than quoted and a
 * quantity no greater, each quote line once; lines as quoted are matched first. */
function covered(quoted: readonly Line[], lines: readonly Line[]): boolean[] {
  const left: (Line | undefined)[] = [...quoted];
  const out = lines.map(() => false);
  const net = (l: Line) => dec(netRate(l.rate, l.discountPercent));
  for (const exact of [true, false]) {
    lines.forEach((l, i) => {
      if (out[i] === true) return;
      const at = left.findIndex((q) => q !== undefined && q.itemId === l.itemId && (exact
        ? dec(l.qty).eq(dec(q.qty)) && net(l).eq(net(q)) : dec(l.qty).lte(dec(q.qty)) && net(l).gte(net(q))));
      if (at < 0) return;
      left[at] = undefined;
      out[i] = true;
    });
  }
  return out;
}

/** `listed`, the order date's rates, with each covered line's replaced where the quote's day was cheaper before GST, or
 * where only the quote's day had one. */
export async function quotedRates(ctx: Ctx, from: FromQuote, o: { partyId: string; on: string; listId: string | null }, lines: readonly Line[],
  listed: ListRate[]): Promise<ListRate[]> {
  const tx = salesTx(ctx);
  const [quote] = await tx.select({ partyId: salesQuotes.partyId, date: salesQuotes.businessDate,
    validUntil: salesQuotes.validUntil, owner: salesQuotes.createdBy }).from(salesQuotes).where(eq(salesQuotes.id, from.id));
  // Whoever accepted it could read it, so a change of its order by them still honours it.
  if (quote === undefined || !ctx.can('sales:read', { owner: quote.owner }) || quote.partyId !== o.partyId || (quote.validUntil !== null && from.madeOn > quote.validUntil)) return listed;
  const its = await tx.select({ itemId: salesQuoteLines.itemId, qty: salesQuoteLines.qty, rate: salesQuoteLines.rate,
    discountPercent: salesQuoteLines.discountPercent, entered: salesQuoteLines.createdAt }).from(salesQuoteLines)
    .where(eq(salesQuoteLines.quoteId, from.id)).orderBy(asc(salesQuoteLines.lineNo));
  const is = covered(its, lines);
  const entered = its.map((l) => indiaDate(l.entered)).reduce((a, b) => (b > a ? b : a), quote.date);
  const then = await listRatesOf(ctx, o.listId, entered, lines.map((l) => l.itemId));
  // GST is taken out only to compare a rate that includes it with one that doesn't.
  const mixed = then.some((t, i) => t.listRate !== null && listed[i]?.listRate != null && t.listTaxInclusive !== listed[i]?.listTaxInclusive);
  const gst = mixed ? (await amountsOf(ctx, o.partyId, o.on, lines)).lines.map((l) => l.gstRate) : [];
  const before = (r: ListRate & { listRate: string }, i: number) => dec(listRateBeforeTax(r.listRate, r.listTaxInclusive, gst[i] ?? '0'));
  return listed.map((now, i) => {
    const was = then[i];
    if (is[i] !== true || was === undefined || was.listRate === null) return now;
    return now.listRate === null || before(was as ListRate & { listRate: string }, i).lt(before(now as ListRate & { listRate: string }, i)) ? was : now;
  });
}
