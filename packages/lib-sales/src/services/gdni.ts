// Goods Delivered Not Invoiced by delivery line, for the books check (RAD-95, folded into RAD-160; ADR-006 §7): what
// each posted delivery line went out at, and what's left of it once posted invoices and delivery returns have moved
// theirs (ADR-006 §4: an invoice moves its share to Cost of Goods Sold, a return back to stock). Every document counts,
// whoever made it, so this file reads past the record scope, as lib-purchasing's GRNI does (E7's exemption, the
// architect's ruling on RAD-95). Its rules: it answers only money sums keyed by delivery-line id, never a name, party,
// quantity or maker; and only the books check calls it, under journal:read.
// As at a date, a document counts from its own business date until its cancellation entry's date.
// shortcut: it reads every delivery, invoice and return line on each check, as GRNI does; bound it by date, or keep a
// per-line summary, once the books check's time grows with the years of documents.
import { deliveries, deliveryLines, deliveryReturnLines, deliveryReturns, invoiceLines, invoices, salesTx } from '@radcore/db/sales';
import { entryDates } from '@radcore/lib-accounts';
import { dec, roundMoney, type Decimal, type Money } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { eq, inArray } from 'drizzle-orm';

type Part = { line: string | null; value: string | null; date: string; cancelEntryId: string | null; status: string };

/** Which documents count as at `asAt`: posted by the date, and not cancelled by then (by its cancellation entry's date). */
async function counting(ctx: Ctx, parts: readonly Part[], asAt?: string): Promise<(p: Part) => boolean> {
  const dates = await entryDates(ctx, parts.flatMap((p) => (p.cancelEntryId === null ? [] : [p.cancelEntryId])));
  return (p) => (asAt === undefined || p.date <= asAt) && (p.status !== 'cancelled' || (asAt !== undefined
    && p.cancelEntryId !== null && (dates.get(p.cancelEntryId) ?? '') > asAt));
}

/** Each delivery line's value and what's still open of it, as at `asAt` (now when it's left out). */
export async function gdniByDeliveryLine(ctx: Ctx, asAt?: string): Promise<{ deliveryLineId: string; accrued: Money; open: Money }[]> {
  const tx = salesTx(ctx);
  const done = ['posted', 'cancelled'];
  const delivered: Part[] = await tx.select({ line: deliveryLines.id, value: deliveryLines.value, date: deliveries.businessDate,
    cancelEntryId: deliveries.cancelEntryId, status: deliveries.status })
    .from(deliveryLines).innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId)).where(inArray(deliveries.status, done));
  const invoiced: Part[] = await tx.select({ line: invoiceLines.deliveryLineId, value: invoiceLines.cost, date: invoices.businessDate,
    cancelEntryId: invoices.cancelEntryId, status: invoices.status })
    .from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId)).where(inArray(invoices.status, done));
  const returned: Part[] = await tx.select({ line: deliveryReturnLines.deliveryLineId, value: deliveryReturnLines.value,
    date: deliveryReturns.businessDate, cancelEntryId: deliveryReturns.cancelEntryId, status: deliveryReturns.status })
    .from(deliveryReturnLines).innerJoin(deliveryReturns, eq(deliveryReturns.id, deliveryReturnLines.returnId))
    .where(inArray(deliveryReturns.status, done));
  const counts = await counting(ctx, [...delivered, ...invoiced, ...returned], asAt);
  const lines = new Map<string, { accrued: Decimal; open: Decimal }>();
  const add = (parts: readonly Part[], sign: 1 | -1, isAccrual: boolean) => {
    for (const p of parts) {
      if (p.line === null || !counts(p)) continue;
      const v = dec(p.value ?? '0');
      const l = lines.get(p.line) ?? { accrued: dec('0'), open: dec('0') };
      lines.set(p.line, { accrued: isAccrual ? l.accrued.plus(v) : l.accrued, open: l.open.plus(v.times(sign)) });
    }
  };
  add(delivered, 1, true);
  add(invoiced, -1, false);
  add(returned, -1, false);
  return [...lines].map(([deliveryLineId, l]) => ({ deliveryLineId, accrued: roundMoney(l.accrued), open: roundMoney(l.open) }));
}
