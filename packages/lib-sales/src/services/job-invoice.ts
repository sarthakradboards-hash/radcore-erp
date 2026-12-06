// "Bill again" for a service job (ADR-011 §6), reached by no route: after its invoice was cancelled, the job's delivery is invoiced
// again, whole, so a job has one live invoice. The goods stay delivered, and the new invoice is shipped to the shop as the first was.
import { deliveryLines, deliveries, invoiceLines, invoices, salesOrders, salesTx } from '@radcore/db/sales';
import { companyForInvoice, receiptsApplied } from '@radcore/lib-accounts';
import { quantityString } from '@radcore/lib-common';
import { AppError, type Ctx, linkRecord } from '@radcore/lib-platform';
import { and, asc, eq, ne } from 'drizzle-orm';
import { postInvoiceNow } from './invoice-post.ts';
import { addJobInvoice } from './invoices.ts';

/** The job's delivery invoiced again, posted: only while it has no live invoice (`already_billed`), and only a job's own delivery. */
export async function invoiceJobDelivery(ctx: Ctx, { deliveryId, businessDate }: { deliveryId: string; businessDate: string }): Promise<{ id: string; number: string; total: string }> {
  const tx = salesTx(ctx);
  const [row] = await tx.select({ owner: deliveries.owner, status: deliveries.status, partyId: deliveries.partyId, orderId: deliveries.orderId }).from(deliveries)
    .where(eq(deliveries.id, deliveryId)).for('update');
  if (row !== undefined) ctx.see('sales:read', { owner: row.owner });
  const [order] = row === undefined ? [] : await tx.select({ source: salesOrders.source }).from(salesOrders).where(eq(salesOrders.id, row.orderId));
  const d = row === undefined ? undefined : { ...row, source: order?.source ?? null };
  if (d === undefined || d.source !== 'job') throw new AppError('not_found', 'There is no such job delivery');
  if (d.status !== 'posted') throw new AppError('wrong_status', `This delivery is ${d.status}: only a posted one is billed`);
  const [live] = await tx.select({ id: invoices.id }).from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId))
    .where(and(eq(deliveryLines.deliveryId, deliveryId), ne(invoices.status, 'cancelled'))).limit(1);
  if (live !== undefined) throw new AppError('already_billed', 'This job already has a live invoice: cancel it first');
  const lines = await tx.select({ id: deliveryLines.id, qty: deliveryLines.qty }).from(deliveryLines).where(eq(deliveryLines.deliveryId, deliveryId)).orderBy(asc(deliveryLines.lineNo));
  const shop = await companyForInvoice(ctx);
  const invoice = await addJobInvoice(ctx, { partyId: d.partyId, businessDate, notes: null, shipTo: { name: shop.legalName,
    address: [shop.addressLine1, shop.addressLine2, shop.city, shop.pincode].filter((x) => x !== null && x !== '').join(', '), stateCode: shop.stateCode },
    lines: lines.map((l) => ({ deliveryLineId: l.id, qty: quantityString().parse(l.qty) })) });
  const posted = await postInvoiceNow(ctx, invoice);
  return { id: invoice.id, number: posted.number, total: posted.total };
}

/** The receipts paid against a job's live invoice, for the customer's tracking page (RAD-188), read only by that page's own link (the caller names its job's delivery): its number, date and amount, never the account or payer. */
export async function jobReceipts(ctx: Ctx, deliveryId: string): Promise<{ number: string; businessDate: string; amount: string }[]> {
  linkRecord(ctx, 'service.track');
  const live = await salesTx(ctx).select({ id: invoices.id }).from(invoiceLines).innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId)).where(and(eq(deliveryLines.deliveryId, deliveryId), eq(invoices.status, 'posted')));
  return receiptsApplied(ctx, 'invoices', [...new Set(live.map((i: { id: string }) => i.id))]);
}
