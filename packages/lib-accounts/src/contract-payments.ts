// Receipts, payments and refunds as they're read (M3-12, RAD-116; for ui-2's RAD-126), re-exported by ./contract: a
// page of them and one with what it's applied to. Under payments:read, all-only, as receipts:print (payments isn't a
// scoped table). Like every contract file it imports only zod and lib-common (D5).
import { dateRange, dateString, idString, listFilter, listInput, listOf, momentString, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const kind = z.enum(['receipt', 'payment', 'refund']);
const status = z.enum(['draft', 'posted', 'cancelled']);

/** A payment as a list shows it: its number (a draft waiting for approval has none), party, date, figures, the money
 * account it went through, and the money's own trail (`reference`: an approval code, UTR or cheque number). */
const payment = z.object({
  id: idString(), kind, status, number: z.string().nullable(), partyId: idString(), partyName: z.string(), businessDate: dateString(),
  amount: moneyString(), tds: moneyString(), accountId: idString(), accountName: z.string(), reference: z.string().nullable(),
  /** The receipt a refund pays back, or the credit (a credit note) it pays out. */
  refundOf: idString().nullable(), credit: z.object({ table: z.string(), id: idString() }).nullable(),
  recordedAt: momentString(),
  /** What's left of a posted receipt or payment to apply (RAD-229); null for any other row. */
  left: moneyString({ signed: true }).nullable(),
  /** A draft whose cash-limit request is still undecided: false for a refused one (RAD-223). */
  awaitingApproval: z.boolean(),
});

/** GET /payments (payments:read): newest first, a page at a time, searched by number or party's name and by date. */
export const listPaymentsContract = sessionContract('GET', '/payments', 'payments:read', {
  input: listInput(z.object({ kind: kind.optional(), status: status.optional(), partyId: idString().optional(), ...listFilter })),
  output: listOf(payment),
});

/** GET /payments/:id (payments:read): with its narration, why it was cancelled, what it's applied to (each live
 * allocation: the document, the amount, the date), and what's left of it after those and its posted refunds. */
export const getPaymentContract = sessionContract('GET', '/payments/:id', 'payments:read', {
  input: z.object({ id: idString() }),
  output: payment.extend({
    narration: z.string().nullable(), cancelReason: z.string().nullable(),
    allocations: z.array(z.object({ id: idString(), documentTable: z.string(), documentId: idString(), amount: moneyString(), businessDate: dateString() })),
    allocated: moneyString(), refunded: moneyString(), left: moneyString({ signed: true }),
  }),
});

/** GET /payments/receipt-totals (payments:read, all-only as the list): what customers paid in. The posted receipts (advances and
 * held receipts too, cancelled and draft ones out) whose business date is in `dates` (all time if none), by calendar month,
 * oldest first, and all together: the sum of the list's `kind=receipt`, `status=posted` rows' `amount` for the same dates. Before
 * refunds (those are their own rows) and before TDS, which is withheld, not received. A month with no receipt is left out, so a chart fills it with zero. */
export const getReceiptTotals = sessionContract('GET', '/payments/receipt-totals', 'payments:read', {
  input: z.object({ dates: dateRange().optional() }),
  output: z.object({ months: z.array(z.object({ month: z.string(), count: z.number().int().nonnegative(), total: moneyString() })),
    count: z.number().int().nonnegative(), total: moneyString() }),
});
