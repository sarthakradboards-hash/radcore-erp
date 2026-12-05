// What an online order was paid (M7-03, RAD-201; ADR-013 §8, RC-138). A successful Shopify transaction is money already
// in the shop's hands, so it is a receipt into the Shopify settlements account for the order's customer, and is set against
// the order's invoice as that is posted: a paid online order is never chased as unpaid. A transaction that comes before its
// order is kept, and its receipt is made when the order is taken.
import { channelOrderPayments, channelOrders, deliveryLines, invoiceLines, salesOrderLines, salesTx } from '@radcore/db/sales';
import { allocatePayment, moneyAccountRefusal, recordCounterReceipt, systemAccountId } from '@radcore/lib-accounts';
import { dec, moneyString, roundMoney } from '@radcore/lib-common';
import { type Ctx, defineSetting } from '@radcore/lib-platform';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getOrderById } from './orders.ts';

const CHANNEL = 'shopify';

/** Where the store's payments land: the seeded Shopify settlements account while it's unset, which a payout journal later moves to the bank. */
export const SHOPIFY_ACCOUNT = defineSetting('sales.shopify_account', z.uuid().nullable(), null, {
  label: 'Account for online store payments',
  description: 'Where payments taken by the online store go. Unset, they go to Shopify settlements, moved to the bank when the store pays out.',
  input: { kind: 'reference', record: 'account' },
  check: async (ctx, id) => (id === null ? null : moneyAccountRefusal(ctx, id)),
});

/** Receipts for the order's payments that have none yet, once the order exists and so has its customer: taken, held for an edit, or cancelled (late money still arrived, and sits as the party’s advance until refunded). */
export async function receiveOnlinePayments(ctx: Ctx, orderExternalId: string): Promise<void> {
  const tx = salesTx(ctx);
  const [taken] = await tx.select({ label: channelOrders.label, orderId: channelOrders.orderId }).from(channelOrders)
    .where(and(eq(channelOrders.channel, CHANNEL), eq(channelOrders.externalId, orderExternalId)));
  if (taken?.orderId == null) return;
  const open = await tx.select().from(channelOrderPayments).where(and(eq(channelOrderPayments.channel, CHANNEL),
    eq(channelOrderPayments.orderExternalId, orderExternalId), isNull(channelOrderPayments.receiptId))).orderBy(asc(channelOrderPayments.id)).for('update');
  if (open.length === 0) return;
  const order = { label: taken.label, partyId: (await getOrderById(ctx, { id: taken.orderId })).partyId };
  const accountId = ctx.settings.get(SHOPIFY_ACCOUNT) ?? await systemAccountId(ctx, 'shopify_settlements');
  for (const p of open) {
    const r = await recordCounterReceipt(ctx, { partyId: order.partyId, businessDate: p.paidOn, amount: roundMoney(p.amount), accountId,
      narration: `Shopify order ${order.label ?? orderExternalId}`, reference: `shopify:${p.externalId}` });
    await tx.update(channelOrderPayments).set({ receiptId: r.id }).where(eq(channelOrderPayments.id, p.id));
  }
}

/** At an invoice's posting: what the store was paid for the orders it bills is set against it, at most its total, in the
 * payments' order. The receipt is locked before the payment's allocation check locks the invoice (ADR-005 §7a). */
export async function applyOnlinePayments(ctx: Ctx, invoice: { id: string; businessDate: string; total: string }): Promise<void> {
  const tx = salesTx(ctx);
  const named = await tx.select({ id: channelOrderPayments.id }).from(invoiceLines)
    .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId)).innerJoin(salesOrderLines, eq(salesOrderLines.id, deliveryLines.orderLineId))
    .innerJoin(channelOrders, eq(channelOrders.orderId, salesOrderLines.orderId))
    .innerJoin(channelOrderPayments, and(eq(channelOrderPayments.channel, channelOrders.channel), eq(channelOrderPayments.orderExternalId, channelOrders.externalId)))
    .where(eq(invoiceLines.invoiceId, invoice.id));
  if (named.length === 0) return;
  // Locked in the receipts' order, and read again under the lock, so two invoices of one order posted together take turns and the
  // second sees what the first applied.
  const rows = await tx.select({ id: channelOrderPayments.id, receiptId: channelOrderPayments.receiptId, paidOn: channelOrderPayments.paidOn,
    amount: channelOrderPayments.amount, applied: channelOrderPayments.appliedAmount }).from(channelOrderPayments)
    .where(and(inArray(channelOrderPayments.id, named.map((n) => n.id)), isNotNull(channelOrderPayments.receiptId)))
    .orderBy(asc(channelOrderPayments.receiptId)).for('update');
  let left = dec(invoice.total);
  for (const p of rows) {
    const take = dec(p.amount).minus(p.applied);
    const use = take.lt(left) ? take : left;
    if (!use.gt(0) || p.receiptId === null) continue;
    const on = p.paidOn > invoice.businessDate ? p.paidOn : invoice.businessDate;
    await allocatePayment(ctx, { id: p.receiptId, businessDate: on, lines: [{ documentTable: 'invoices', documentId: invoice.id, amount: moneyString().parse(use.toFixed(2)) }] });
    await tx.update(channelOrderPayments).set({ appliedAmount: moneyString().parse(dec(p.applied).plus(use).toFixed(2)) }).where(eq(channelOrderPayments.id, p.id));
    left = left.minus(use);
  }
}
