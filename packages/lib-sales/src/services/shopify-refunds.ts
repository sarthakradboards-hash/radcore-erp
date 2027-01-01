// A Shopify refund (M7-03, RAD-201; ADR-013 §5, §8; D-21): it becomes a credit-note draft for approval (credit_notes:approve), the
// money going back out of the settlements account when it is approved and posts; nothing reduces an issued invoice directly. A
// refund the notes can't take cleanly, with no invoice yet, spread over several, or whose figures are off by more than a rupee, is
// held for a person with its reasons: it shows on the online orders list as an entry of its own until a person closes it, and nothing is drafted.
import { channelOrderRefunds, channelOrders, deliveryLines, invoiceLines, salesOrderLines, salesTx } from '@radcore/db/sales';
import { lockPeriod, systemAccountId } from '@radcore/lib-accounts';
import { dec, moneyString, roundMoney, sum } from '@radcore/lib-common';
import { parseShopifyRefund } from '@radcore/lib-integrations';
import { AppError, holdTurn, type Ctx, type JobContract, today, type WebhookDelivery, webhookDelivery } from '@radcore/lib-platform';
import { noteChannelVariants } from '@radcore/lib-stock';
import { and, eq, inArray } from 'drizzle-orm';
import { addCreditNote, invoiceToCredit, noteFigures } from './credit-notes.ts';
import { askCreditNoteApproval } from './credit-note-post.ts';
import { CHANNEL, Hold, orderTurn, type Reason } from './shopify-orders.ts';
import { SHOPIFY_ACCOUNT } from './shopify-payments.ts';

const TOLERANCE = '1';

/** The refund job's own principal: the order keys of the other Shopify jobs, and the credit note keys to draft one and ask for its approval. */
export const shopifyRefundJob: JobContract<{ id: string }> = { name: 'sales.shopify-refund', principal: { kind: 'system', name: 'shopify-refunds',
  permissions: ['sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read', 'credit_notes:write'] }, input: webhookDelivery };

/** The invoice that bills every refunded item of the order, once each, and the line of each; or why there isn't one. */
async function invoiceFor(ctx: Ctx, orderId: string, items: string[]): Promise<{ invoiceId: string; lineIds: string[] }> {
  const rows = await salesTx(ctx).select({ invoiceId: invoiceLines.invoiceId, lineId: invoiceLines.id, itemId: salesOrderLines.itemId }).from(invoiceLines)
    .innerJoin(deliveryLines, eq(deliveryLines.id, invoiceLines.deliveryLineId)).innerJoin(salesOrderLines, eq(salesOrderLines.id, deliveryLines.orderLineId))
    .where(and(eq(salesOrderLines.orderId, orderId), inArray(salesOrderLines.itemId, items)));
  const posted: { invoiceId: string; lineIds: string[] }[] = [];
  for (const invoiceId of [...new Set(rows.map((r) => r.invoiceId))].toSorted()) {
    const mine = rows.filter((r) => r.invoiceId === invoiceId);
    // Only a posted invoice is credited, and each refunded item must be on it exactly once.
    const ok = await invoiceToCredit(ctx, invoiceId, 'credit_notes:write').then(() => true, (e: unknown) => { if (e instanceof AppError) return false; throw e; });
    const lineIds = items.map((i) => mine.filter((r) => r.itemId === i));
    if (ok && lineIds.every((l) => l.length === 1)) posted.push({ invoiceId, lineIds: lineIds.map((l) => l[0]?.lineId ?? '') });
  }
  const [only, ...more] = posted;
  if (only === undefined) throw new Hold([{ code: 'refund_no_invoice', message: 'No posted invoice of this order bills the refunded goods yet: pay the customer back by hand, or cancel the order' }]);
  if (more.length > 0) throw new Hold([{ code: 'refund_several_invoices', message: 'Several invoices of this order bill the refunded goods: credit them by hand' }]);
  return only;
}

/** The refund job (a Shopify refunds/create): once by the refund's id; a credit-note draft sent for approval, or held. */
export async function takeShopifyRefund(ctx: Ctx, delivery: WebhookDelivery): Promise<void> {
  let r;
  try {
    r = parseShopifyRefund(delivery.payload);
  } catch {
    return;
  }
  await lockPeriod(ctx); // the period first, then this order's turn (ADR-006 §1)
  await holdTurn(ctx, orderTurn(r.orderExternalId));
  const tx = salesTx(ctx);
  const cash = roundMoney(sum(r.cash).toString());
  const [fresh] = await tx.insert(channelOrderRefunds).values({ channel: CHANNEL, orderExternalId: r.orderExternalId, externalId: r.externalId, amount: cash,
    status: 'held' }).onConflictDoNothing().returning({ id: channelOrderRefunds.id });
  if (fresh === undefined) return; // a repeat of a refund already taken
  const held = (reasons: Reason[]) => tx.update(channelOrderRefunds).set({ status: 'held', holdReasons: reasons }).where(eq(channelOrderRefunds.id, fresh.id));
  const [order] = await tx.select({ id: channelOrders.id, status: channelOrders.status, orderId: channelOrders.orderId }).from(channelOrders)
    .where(and(eq(channelOrders.channel, CHANNEL), eq(channelOrders.externalId, r.orderExternalId))).for('update');
  const reasons: Reason[] = [];
  if (order?.orderId == null) reasons.push({ code: 'refund_no_order', message: 'Shopify refunded an order RadCore has not taken: credit it by hand if it should be' });
  if (r.currencies.some((c) => c !== 'INR')) reasons.push({ code: 'currency', message: 'The refund is not in rupees' });
  if (r.lines.length === 0 || r.lines.some((l) => l.variantId === null)) reasons.push({ code: 'refund_no_lines', message: 'The refund names no goods: credit it by hand' });
  if (reasons.length === 0 && order?.orderId != null) {
    try {
      const mapped = await noteChannelVariants(ctx, CHANNEL, r.lines.flatMap((l) => (l.variantId === null ? [] : [{ externalId: l.variantId, sku: null, title: '' }])));
      const items = r.lines.map((l) => mapped.get(l.variantId ?? '') ?? '');
      if (items.some((i) => i === '') || new Set(items).size !== items.length) throw new Hold([{ code: 'refund_unclear', message: 'The refunded goods are not each one mapped line of the order' }]);
      const noteId = await tx.transaction(async () => {
        const { invoiceId, lineIds } = await invoiceFor(ctx, order.orderId ?? '', items);
        const account = ctx.settings.get(SHOPIFY_ACCOUNT) ?? await systemAccountId(ctx, 'shopify_settlements');
        const noteLines = r.lines.map((l, n) => ({ invoiceLineId: lineIds[n] ?? '', taxable: moneyString().parse(dec(l.subtotal).toFixed(2)) }));
        // A line refunded at nothing would draft a note line for 0, which would take a number for nothing (D-083).
        if (noteLines.some((l) => dec(l.taxable).isZero())) throw new Hold([{ code: 'refund_unclear', message: 'A refunded line is for nothing: credit it by hand' }]);
        // The note's own figures against what the store refunded: a rupee either way is rounding, more is a refund it didn't work the same way.
        // A refund a little over the note is capped at the note's total, so both sides of the rupee are treated alike.
        const inv = await invoiceToCredit(ctx, invoiceId, 'credit_notes:write');
        const total = roundMoney(sum((await noteFigures(ctx, inv, 'value', noteLines)).map((f) => f.lineTotal)).toDecimalPlaces(0));
        if (dec(cash).gt(0) && dec(total).minus(cash).abs().gt(TOLERANCE)) {
          throw new Hold([{ code: 'refund_total_mismatch', message: `Shopify refunded ${cash}; the credit note works out to ${total}` }]);
        }
        const { id } = await addCreditNote(ctx, { invoiceId, kind: 'value', businessDate: today(), locationId: null, reason: `Shopify refund ${r.externalId}`,
          refund: dec(cash).gt(0) ? { amount: dec(cash).gt(total) ? total : cash, accountId: account } : null, lines: noteLines });
        await askCreditNoteApproval(ctx, { id });
        return id;
      });
      await tx.update(channelOrderRefunds).set({ status: 'drafted', creditNoteId: noteId, holdReasons: [] }).where(eq(channelOrderRefunds.id, fresh.id));
      return;
    } catch (e) {
      if (e instanceof Hold) reasons.push(...e.reasons);
      else if (e instanceof AppError) reasons.push(...(e.issues.length > 0 ? e.issues.map((i) => ({ code: i.code, message: i.message })) : [{ code: e.code, message: e.message }]));
      else throw e;
    }
  }
  await held(reasons);
}
