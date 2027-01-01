// Who bought a delivered unit, for its page (RAD-273): its delivery and the posted invoice that billed the line.
import { deliveries, deliveryLines, invoiceLines, invoices, salesTx } from '@radcore/db/sales';
import { isFranchisee, partyNames } from '@radcore/lib-accounts';
import type { Ctx } from '@radcore/lib-platform';
import { and, asc, eq } from 'drizzle-orm';

type Doc = { id: string; number: string };

/** Each document only to someone who may read that sale on its owner; `hidden` when they may read neither. */
export async function unitBuyer(ctx: Ctx, deliveryLineId: string): Promise<{ hidden: boolean; customer: { id: string; name: string } | null;
  invoice: Doc | null; delivery: Doc | null }> {
  const tx = salesTx(ctx);
  const [sent] = await tx.select({ id: deliveries.id, number: deliveries.number, partyId: deliveries.partyId, owner: deliveries.owner })
    .from(deliveryLines).innerJoin(deliveries, eq(deliveries.id, deliveryLines.deliveryId)).where(eq(deliveryLines.id, deliveryLineId));
  // The earliest posted one, as the sale date is.
  const [billed] = await tx.select({ id: invoices.id, number: invoices.number, partyId: invoices.partyId, owner: invoices.owner })
    .from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(invoiceLines.deliveryLineId, deliveryLineId), eq(invoices.status, 'posted'))).orderBy(asc(invoices.businessDate)).limit(1);
  const may = <T extends { owner: string; number: string | null }>(d: T | undefined) =>
    d !== undefined && d.number !== null && ctx.can('sales:read', { owner: d.owner }) ? { ...d, number: d.number } : null;
  const [invoice, delivery] = [may(billed), may(sent)];
  const shown = invoice ?? delivery;
  return {
    hidden: shown === null,
    customer: shown === null ? null : { id: shown.partyId, name: (await partyNames(ctx, [shown.partyId])).get(shown.partyId) ?? '' },
    invoice: invoice === null ? null : { id: invoice.id, number: invoice.number },
    delivery: delivery === null ? null : { id: delivery.id, number: delivery.number },
  };
}

/** The date of the invoice that sold this delivered line to a franchise; null if it isn't billed, or not to one (D-054). */
export async function franchiseBilledOn(ctx: Ctx, deliveryLineId: string): Promise<string | null> {
  // Only who records riders, or may read sales, learns a sale was a franchise's.
  if (!ctx.can('units:register') && !ctx.can('sales:read')) return null;
  const [billed] = await salesTx(ctx).select({ on: invoices.businessDate, partyId: invoices.partyId })
    .from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(invoiceLines.deliveryLineId, deliveryLineId), eq(invoices.status, 'posted'))).orderBy(asc(invoices.businessDate)).limit(1);
  return billed !== undefined && await isFranchisee(ctx, billed.partyId) ? billed.on : null;
}
