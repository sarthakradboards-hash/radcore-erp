// The quick bill’s money (M3-11, RAD-115): what each payment becomes, the receipts taken first and applied to the bill last.
import { allocatePayment, moneyAccountRefusal, recordCounterReceipt, systemAccountId, systemPartyId } from '@radcore/lib-accounts';
import { dec, type In, looksLikeCardNumber, type Money, roundMoney, sum } from '@radcore/lib-common';
import { AppError, type Ctx, defineSetting } from '@radcore/lib-platform';
import { z } from 'zod';
import type { createQuickBill } from '../contract.ts';
import { getOrderById } from './orders.ts';

export type Payment = In<typeof createQuickBill>['payments'][number];

/** Where a card machine's money lands (Sarthak, 22 Nov): the seeded Card settlements account while it's unset, which a
 * manual journal empties into the bank, the machine's fee as an expense; or straight to a bank account. */
export const CARD_ACCOUNT = defineSetting('sales.card_account', z.uuid().nullable(), null, {
  label: 'Account for card payments',
  description: 'Where the counter’s card payments go. Unset, they go to Card settlements, moved to the bank by a journal with the machine’s fee.',
  input: { kind: 'reference', record: 'account' },
  check: async (ctx, id) => (id === null ? null : moneyAccountRefusal(ctx, id)),
});

/** A card's approval code: required, and never card digits (Sarthak; the architect's ruling). */
function cardCode(p: Extract<Payment, { method: 'card' }>, n: number): string {
  const path = ['payments', n, 'approvalCode'];
  if (p.approvalCode === undefined) {
    throw new AppError('approval_code_required', 'A card payment needs the card machine’s approval code',
      [{ path, code: 'approval_code_required', message: 'Type the approval code from the machine’s slip' }]);
  }
  if (looksLikeCardNumber(p.approvalCode)) {
    throw new AppError('looks_like_card_number', 'That looks like a card number: type the approval code, never the card’s digits',
      [{ path, code: 'looks_like_card_number', message: 'Type the approval code, not the card number' }]);
  }
  return p.approvalCode;
}

/** The receipts to take: the cash as one (so the Counter customer's cash limit is this bill's, RAD-115), each card
 * payment and each bank payment on its own, with its reference. */
export async function receiptsOf(ctx: Ctx, payments: readonly Payment[]) {
  for (const [n, p] of payments.entries()) {
    if (!dec(p.amount).gt(0)) {
      throw new AppError('no_payment_amount', 'Each payment is more than 0', [{ path: ['payments', n, 'amount'], code: 'no_payment_amount',
        message: 'Type what was paid, or remove the payment' }]);
    }
  }
  const cash = payments.filter((p) => p.method === 'cash');
  const card = ctx.settings.get(CARD_ACCOUNT) ?? await systemAccountId(ctx, 'card_settlements');
  return [
    ...(cash.length === 0 ? [] : [{ accountId: await systemAccountId(ctx, 'cash'), amount: roundMoney(sum(cash.map((p) => p.amount))),
      reference: undefined }]),
    ...payments.flatMap((p, n) => p.method === 'card' ? [{ accountId: card, amount: p.amount, reference: cardCode(p, n) }]
      : p.method === 'bank' ? [{ accountId: p.accountId, amount: p.amount, reference: p.reference }] : []),
  ];
}

export type Receipt = { id: string; number: string; amount: Money };
/** The Counter customer paid short of its bill (`total`): it pays in full, or names its buyer. */
export const payInFull = (total: string) => new AppError('walk_in_pays_in_full',
  `The Counter customer pays the whole bill of ${total}: to leave a balance, add the buyer’s name and phone`,
  [{ path: ['payments'], code: 'walk_in_pays_in_full', message: `Take ${total} in all, or add the buyer’s name and phone` }]);
/** The receipts, taken first. The quick bill's go through lib-accounts under its own keys, not payments:write, as a
 * booking's advance does (the architect on RAD-115): receipts only, never a payment out or a refund; at most the bill
 * (`overpaid`, in settle); each applied to this bill's invoice before the save ends; and cash still within the day's
 * limit. */
export async function takeReceipts(ctx: Ctx, partyId: string, businessDate: string, taken: Awaited<ReturnType<typeof receiptsOf>>): Promise<Receipt[]> {
  const receipts: Receipt[] = [];
  for (const r of taken) {
    const made = await recordCounterReceipt(ctx, { partyId, businessDate, amount: r.amount, accountId: r.accountId,
      narration: 'Quick bill', ...(r.reference === undefined ? {} : { reference: r.reference }) });
    if (made.status !== 'posted' || made.number === null) {
      throw new AppError('cash_over_limit', 'That’s more cash than may be taken from one person in a day (section 269ST): take the rest by UPI, card or bank',
        [{ path: ['payments'], code: 'cash_over_limit', message: 'Take less in cash' }]);
    }
    receipts.push({ id: made.id, number: made.number, amount: r.amount });
  }
  return receipts;
}

/** The Counter customer never carries credit (the architect on RAD-115): credit means a named party, so a walk-in bill
 * is paid in full, judged on the order's total, rounded to the rupee as its invoice's will be, before any check runs. A
 * total that can't be worked out yet (a missing GST rate) is confirming's to refuse, by name. */
export async function walkInPaysInFull(ctx: Ctx, partyId: string, orderId: string, paid: readonly { amount: string }[]): Promise<void> {
  if (partyId !== await systemPartyId(ctx, 'walk_in')) return;
  const { total } = (await getOrderById(ctx, { id: orderId })).amounts;
  if (total !== null && dec(sum(paid.map((p) => p.amount))).lt(total)) throw payInFull(total);
}

/** At most the bill, and every receipt applied to this bill's invoice, so the quick bill leaves no advance standing; and a
 * walk-in's bill paid in full on the invoice's own total, which is what's owed (auditor-2 on #304). */
export async function settle(ctx: Ctx, receipts: readonly Receipt[], s: { partyId: string; invoiceId: string; total: string; businessDate: string }) {
  const { invoiceId, total, businessDate } = s;
  const paid = roundMoney(sum(receipts.map((r) => r.amount)));
  if (s.partyId === await systemPartyId(ctx, 'walk_in') && dec(paid).lt(total)) throw payInFull(total);
  if (dec(paid).gt(total)) {
    throw new AppError('overpaid', `That’s more than the bill of ${total}`, [{ path: ['payments'], code: 'overpaid', message: 'Pay at most the bill' }]);
  }
  for (const r of receipts) {
    await allocatePayment(ctx, { id: r.id, businessDate, lines: [{ documentTable: 'invoices', documentId: invoiceId, amount: r.amount }] });
  }
  return { receipts: receipts.map(({ id, number }) => ({ id, number })), paid, left: roundMoney(dec(total).minus(paid)) };
}
