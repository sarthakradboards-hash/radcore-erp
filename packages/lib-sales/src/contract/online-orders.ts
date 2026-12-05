// The online store's orders (M7-02, RAD-197; ADR-013 §2, §5), re-exported by ../contract.ts: Shopify's two order webhooks,
// each proved by its own signature, and the held-orders list a person releases from or rejects (online_orders:review).
// Like every contract file it imports only zod and lib-common (D5).
import { defineContract, idString, moneyString, reason, sessionContract, WRITE_TX } from '@radcore/lib-common';
import { z } from 'zod';

const hook = (path: string) => defineContract({ method: 'POST', path, auth: 'webhook', perm: null, tx: WRITE_TX,
  input: z.unknown(), output: z.object({}) });

/** Shopify's orders/create, proved by `X-Shopify-Hmac-Sha256` under the app's secret (sales.shopify_webhook_secret). */
export const shopifyOrdersCreateHook = hook('/hooks/shopify/orders-create');
/** Shopify's orders/cancelled, proved the same way. */
export const shopifyOrdersCancelledHook = hook('/hooks/shopify/orders-cancelled');
/** Shopify's orders/updated (an edit after the order was made), proved the same way. */
export const shopifyOrdersUpdatedHook = hook('/hooks/shopify/orders-updated');
/** Shopify's order_transactions/create (a payment on an order), proved the same way. */
export const shopifyTransactionsCreateHook = hook('/hooks/shopify/order-transactions-create');
/** Shopify's payout to the bank, once paid, proved the same way. */
export const shopifyPayoutsPaidHook = hook('/hooks/shopify/payouts-paid');
/** Shopify's refunds/create (money sent back), proved the same way. */
export const shopifyRefundsCreateHook = hook('/hooks/shopify/refunds-create');

export const ONLINE_ORDER_STATUSES = ['held', 'taken', 'rejected', 'cancelled'] as const;

/** GET /sales/online-orders (online_orders:review): the newest 200 of a status. */
export const listOnlineOrders = sessionContract('GET', '/sales/online-orders', 'online_orders:review', {
  input: z.object({ status: z.enum(ONLINE_ORDER_STATUSES).optional() }),
  output: z.object({ items: z.array(z.object({ id: idString(), label: z.string().nullable(), customerName: z.string().nullable(),
    shopTotal: moneyString({ signed: true }).nullable(), status: z.enum(ONLINE_ORDER_STATUSES), orderId: idString().nullable(),
    reasons: z.array(z.object({ code: z.string(), message: z.string() })), decisionReason: z.string().nullable(), receivedAt: z.string(),
    /** Set on an entry that is a held refund, which is closed, not released or set aside. */ refundId: idString().nullable(),
    /** Set on an entry that is a held payout, closed the same way. */ payoutId: idString().nullable() })) }),
});

/** POST /sales/online-orders/:id/release (online_orders:review): takes the held order as it is, through the order's own
 * checks, as a confirmed order. `cannot_release` says what still stops it (an unmapped variant, a check). */
export const releaseOnlineOrder = sessionContract('POST', '/sales/online-orders/:id/release', 'online_orders:review', {
  input: z.object({ id: idString() }), output: z.object({ orderId: idString() }), errors: ['wrong_status', 'cannot_release', 'year_not_open', 'period_locked', 'account_inactive', 'month_filed'],
});

/** POST /sales/online-orders/refunds/:id/close (online_orders:review): a held refund dealt with by hand, closed with the reason. */
export const closeOnlineOrderRefund = sessionContract('POST', '/sales/online-orders/refunds/:id/close', 'online_orders:review', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});

/** POST /sales/online-orders/payouts/:id/close (online_orders:review): a held payout booked by hand, closed with the reason. */
export const closeOnlinePayout = sessionContract('POST', '/sales/online-orders/payouts/:id/close', 'online_orders:review', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});

/** POST /sales/online-orders/:id/reject (online_orders:review): sets the held order aside, with the reason. */
export const rejectOnlineOrder = sessionContract('POST', '/sales/online-orders/:id/reject', 'online_orders:review', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});
