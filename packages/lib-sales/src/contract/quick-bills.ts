// The quick bill (M3-11, RAD-115; ADR-006 §6; ADR-007 §7, §8, §9; the architect's rulings), re-exported by
// ../contract.ts: the counter sale in one save. Its payments come first, as receipts, then the order, its delivery from
// one place and its invoice, each through its own service; then every receipt is applied to the invoice. Whatever isn't
// paid stays on the party's credit, which each stage's credit check judges (an advance already lowers what's owed).
// Like every contract file it imports only zod, lib-common and other libraries' contract entries (D5).
import {
  addressLineString, cityString, dateString, idString, listInput, listOf, momentString, moneyString, pincodeString, principalOut, READ_TX as read, sessionContract,
} from '@radcore/lib-common';
import { z } from 'zod';
import { courierIn, createDelivery, picks, postDelivery } from './deliveries.ts';
import { confirmOrder, createOrder, lineIn, shipToIn } from './documents.ts';
import { createInvoice, postInvoice } from './invoices.ts';

// as const, so the client types these as reads and sends no idempotency key (ui-2, via the coordinator).
const reference = () => z.string().trim().min(1).max(40);

/** How a payment is made: cash; a card, by the machine's approval code alone (never card digits: Sarthak); or into a
 * bank account, with its own reference (a UPI UTR, a cheque number). The code is checked by the service, by name. */
const payment = z.discriminatedUnion('method', [
  z.object({ method: z.literal('cash'), amount: moneyString() }),
  z.object({ method: z.literal('card'), amount: moneyString(), approvalCode: reference().optional() }),
  z.object({ method: z.literal('bank'), amount: moneyString(), accountId: idString(), reference: reference().optional() }),
]);

/** What a stage's own service can refuse, said here as it says it; what taking a receipt and applying it can (lib-accounts'
 * recordPayment and allocatePayment, listed as the bookings contract lists them, so no lib-sales route reaches lib-accounts
 * through its contract); and the quick bill's own. */
const STAGES = [createOrder, confirmOrder, createDelivery, postDelivery, createInvoice, postInvoice];
const MONEY_ERRORS = ['date_in_future', 'year_not_open', 'period_locked', 'month_filed', 'unknown_account', 'not_money_account', 'account_inactive',
  'exceeds_payment', 'exceeds_document', 'document_not_posted'] as const;
// Not ship_to_differs: a quick bill has one order, so its invoice can't meet two addresses (RAD-254).
const ERRORS = [...new Set([...STAGES.flatMap((c) => c.errors).filter((e) => e !== 'ship_to_differs'), ...MONEY_ERRORS, 'cash_over_limit', 'approval_code_required',
  'looks_like_card_number', 'overpaid', 'no_payment_amount', 'walk_in_pays_in_full', 'sent_needs_customer', 'due_date_out_of_range'])];

/**
 * A counter sale in one save: the party (the Counter customer when none is named, below sales.b2c_details_limit), the
 * place its goods leave from, its lines with their batches and serials, and its payments, split as the customer pays.
 * Handed over at the shop (the default), the invoice is shipped to the shop, so the tax is the counter's (CA-08's default). Sent
 * (RAD-255), it's taxed by where it goes: the address typed, else the customer's shipping address, else their billing one;
 * only for a named customer (`sent_needs_customer`), with its courier if given. A `dueDate` replaces the customer's credit days:
 * from the bill's date to 365 days after (`due_date_out_of_range`), past the credit days only with invoices:extend_due. It needs sales:write,
 * deliveries:write and invoices:write, all named when any is missing; the receipts go through lib-accounts under
 * them. A check that needs someone else's approval refuses it (`needs_override`, with its issues), and so does cash
 * past the day's limit (`cash_over_limit`, s.269ST), each with nothing saved. Paying more than the bill is `overpaid`. The
 * Counter customer never carries credit: its bill is paid in full (`walk_in_pays_in_full`).
 */
const handover = z.discriminatedUnion('to', [z.object({ to: z.literal('shop') }),
  z.object({ to: z.literal('sent'), shipTo: shipToIn.nullable().optional(), courier: courierIn.optional() })]);
const billIn = z.object({
  handover: handover.optional(), dueDate: dateString().optional(),
  partyId: idString().optional(), businessDate: dateString(), locationId: idString(), notes: z.string().trim().max(500).nullable(),
  agentId: idString().optional(),
  lines: z.array(lineIn.extend(picks)).min(1, 'Add at least one line').max(200, 'At most 200 lines'),
  payments: z.array(payment).max(10),
});
const sold = z.object({
  order: z.object({ id: idString(), number: z.string() }), delivery: z.object({ id: idString(), number: z.string() }),
  invoice: z.object({ id: idString(), number: z.string() }), receipts: z.array(z.object({ id: idString(), number: z.string() })),
  total: moneyString(), paid: moneyString(), left: moneyString(),
});

export const createQuickBill = sessionContract('POST', '/sales/quick-bills', 'invoices:write', {
  input: billIn, output: sold,
  errors: ERRORS,
  dbErrors: Object.assign({}, ...STAGES.map((c) => c.dbErrors)) as Record<string, { code: (typeof ERRORS)[number]; message: string }>,
});

/**
 * Holds a bill that needs an approval (a discount, a price below cost, credit) for it (Sarthak: "Hold, then complete").
 * The same input as the save and the same keys. Its order is saved a draft, with its place, picks and planned payments
 * (method and amount: no card is charged yet), and its override is asked for, judged with those payments taken. A bill
 * that needs none is `no_override_needed`: save it whole. The Counter customer still pays in full; to leave a balance,
 * `buyer` names them (under sales:counter_credit and parties:write): the party with that phone is offered instead
 * (`buyer_has_party`, to pick it), else a new customer is made, whose unpaid part is then over its (no) limit.
 */
/** A walk-in who leaves a balance, named (the architect on Sarthak's "Allow with approval"): a name, a mobile, and an
 * address at or above sales.b2c_details_limit (Rule 46). The phone is the party's contact only: no lead, no consent. */
const buyer = z.object({ name: z.string().trim().min(1).max(200), phone: z.string().trim().min(1).max(20),
  addressLine1: addressLineString().min(1).optional(), city: cityString().min(1).optional(), pincode: pincodeString().optional() });

export const holdQuickBill = sessionContract('POST', '/sales/quick-bills/hold', 'invoices:write', {
  input: billIn.extend({ buyer: buyer.optional() }), output: z.object({ status: z.literal('pending_override'), orderId: idString(), approvalId: idString(), versionHash: z.string() }),
  errors: [...new Set([...createOrder.errors, 'no_gst_rate', 'company_profile_incomplete', 'walk_in_pays_in_full', 'no_payment_amount',
    'no_override_needed', 'buyer_has_party', 'buyer_details_required', 'buyer_for_walk_in_only', 'looks_like_card_number', 'not_money_account',
    'sent_needs_customer', 'due_date_out_of_range'])],
});

/**
 * Completes a held bill once its override is approved, as held: its planned payments taken first (each card with its
 * approval code, in order), then the order confirmed on its approval, its whole delivery and its invoice through it. A
 * balance that moved since is `version_changed` (ask again); a new kind of issue is `needs_override`. Completing it
 * deletes the hold, so doing it twice, or for an order never held, is `not_held`.
 */
export const completeQuickBill = sessionContract('POST', '/sales/quick-bills/:orderId/complete', 'invoices:write', {
  input: z.object({ orderId: idString(), businessDate: dateString(), approvalCodes: z.array(reference()).max(10) }),
  output: sold, errors: [...new Set([...ERRORS, 'not_held', 'version_changed', 'use_job'])],
  dbErrors: createQuickBill.dbErrors,
});

/**
 * What a quick bill would come to, before it's saved (the architect on RAD-115): each line's tax and total, taxed at the
 * shop as its invoice will be, the round-off and the total, what the payments leave, and the codes of the checks that
 * would need an approval. Read only: no number is taken, nothing is locked or written, and no figure of cost or
 * balance is answered, only the codes. The same pricing, lib-gst and round-off as the save, so this total is the
 * invoice's.
 */
export const previewQuickBill = sessionContract('POST', '/sales/quick-bills/preview', 'invoices:write', {
  tx: read,
  input: billIn,
  output: z.object({
    lines: z.array(z.object({ itemId: idString(), gstRate: z.string(), taxable: moneyString(), cgst: moneyString(), sgst: moneyString(),
      igst: moneyString(), lineTotal: moneyString() })),
    placeOfSupply: z.string(), taxable: moneyString(), cgst: moneyString(), sgst: moneyString(), igst: moneyString(), roundOff: z.string(),
    total: moneyString(), paid: moneyString(), left: moneyString(), issues: z.array(z.string()), noCredit: z.boolean(),
  }),
  errors: [...new Set([...createOrder.errors, 'no_gst_rate', 'company_profile_incomplete', 'sent_needs_customer'])],
});

/**
 * The quick bills held for an approval (RC-190's hold and recall; the architect on RAD-115), oldest first, a page at a
 * time, at the order's scope as completing one is: each one's party, how many items, its planned payments by method and
 * amount (never a reference), where its approval stands, and who held it when. One that won't be finished is thrown
 * away by deleting its draft order, which takes its hold with it.
 */
export const listHeldQuickBills = sessionContract('GET', '/sales/quick-bills/held', 'invoices:write', {
  input: listInput(z.object({})),
  output: listOf(z.object({ orderId: idString(), partyId: idString(), partyName: z.string(), items: z.number().int().nonnegative(),
    payments: z.array(z.object({ method: z.enum(['cash', 'card', 'bank']), amount: moneyString() })),
    approval: z.enum(['waiting', 'approved', 'rejected']), heldBy: principalOut, heldAt: momentString() })),
});
