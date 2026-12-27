// GST paid into the portal's cash ledger (M5-07, RAD-164; ADR-010 §8, §13): a challan from a bank account, by head,
// posting Dr GST Cash Ledger, Cr the bank (`gst_payment`). 3B's set-off spends it at the month's settlement (PR 2).
//   locks (ADR-010 §13): ADR-009 §7's step 1 FOR SHARE (holdPeriod) → the payment → the journal's series, then its own
import { accountsTx, after, gstPayments } from '@radcore/db/accounts';
import { dec, roundMoney, type In, type Out } from '@radcore/lib-common';
import {
  AppError, cursorOf, DATED_PAGE_KEY, defineSeries, found, holdSeries, nextNumber, pageRows, today, type Ctx,
} from '@radcore/lib-platform';
import { desc, eq } from 'drizzle-orm';
import type { cancelGstPayment, listGstPayments, recordGstPayment } from '../contract-gst-payments.ts';
import { refuseIfAnyMatched } from './bank-matching.ts';
import { cashLedger } from './gst-settlement.ts';
import { holdPeriod, JOURNAL_SERIES, lockPeriod, postEntry, reverseEntry } from './journal.ts';
import { moneyAccount } from './payments.ts';

/** GST payments' numbers: GP/YY-YY/NNNN. */
export const GST_PAYMENT_SERIES = defineSeries('accounts.gst_payment', 'GP', { label: 'GST payments' });
const refuseAt = (code: string, message: string, path: (string | number)[]) => new AppError(code, message, [{ path, code, message }]);

/** POST /gst/payments. */
export async function payGst(ctx: Ctx, p: In<typeof recordGstPayment>): Promise<Out<typeof recordGstPayment>> {
  if (p.businessDate > today()) throw refuseAt('date_in_future', 'The date is after today', ['businessDate']);
  await holdPeriod(ctx, p.businessDate);
  if ((await moneyAccount(ctx, p.accountId)).cash) throw refuseAt('not_bank_account', 'GST is paid into the portal from a bank account', ['accountId']);
  const amount = roundMoney(dec(p.igst).plus(dec(p.cgst)).plus(dec(p.sgst)).plus(dec(p.cess)));
  await holdSeries(ctx, [JOURNAL_SERIES, GST_PAYMENT_SERIES]);
  const number = await nextNumber(ctx, GST_PAYMENT_SERIES, p.businessDate);
  const tx = accountsTx(ctx);
  const [row] = await tx.insert(gstPayments).values({ number, businessDate: p.businessDate, cpin: p.cpin, cin: p.cin, accountId: p.accountId,
    igst: p.igst, cgst: p.cgst, sgst: p.sgst, cess: p.cess, amount }).returning({ id: gstPayments.id });
  const id = row?.id ?? '';
  const entry = await postEntry(ctx, { kind: 'gst_payment', businessDate: p.businessDate, source: { table: 'gst_payments', id },
    lines: [{ account: { system: 'gst_cash_ledger' }, debit: amount }, { account: { id: p.accountId }, credit: amount }] });
  await tx.update(gstPayments).set({ postedEntryId: entry.id }).where(eq(gstPayments.id, id));
  return { id, number };
}

/** POST /gst/payments/:id/cancel. In ADR-010 §13's order: the profile and the period lock FOR SHARE, the filed-month row
 * FOR UPDATE (so two cancels, and a cancel and a settlement, take turns and the second sees the first), the payment, then
 * the journal's series. Refused when the cash ledger, less this payment, would be below 0 under any head. */
export async function cancelGstPaymentNow(ctx: Ctx, c: In<typeof cancelGstPayment>): Promise<Out<typeof cancelGstPayment>> {
  if (c.businessDate > today()) throw refuseAt('date_in_future', 'The date is after today', ['businessDate']);
  await lockPeriod(ctx, 'filed');
  await holdPeriod(ctx, c.businessDate);
  const tx = accountsTx(ctx);
  const p = await found(tx.select().from(gstPayments).where(eq(gstPayments.id, c.id)).limit(1).for('update'), 'There’s no such GST payment');
  if (p.cancelledAt !== null || p.postedEntryId === null) throw new AppError('not_posted', 'Only a posted GST payment is cancelled');
  if (c.businessDate < p.businessDate) throw refuseAt('date_before_source', 'A cancellation is dated on or after what it cancels', ['businessDate']);
  const left = await cashLedger(ctx);
  const short = (['igst', 'cgst', 'sgst', 'cess'] as const).filter((h) => dec(left[h]).minus(dec(p[h])).isNegative());
  if (short.length > 0) {
    throw new AppError('cash_ledger_short', `A filed 3B’s settlement has used this payment’s ${short.map((h) => h.toUpperCase()).join(', ')}: `
      + 'undo that filing first');
  }
  await refuseIfAnyMatched(ctx, [p.postedEntryId]);
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const mirror = await reverseEntry(ctx, { entryId: p.postedEntryId, businessDate: c.businessDate, reason: c.reason });
  await tx.update(gstPayments).set({ cancelledAt: new Date(), cancelReason: c.reason, cancelEntryId: mirror.id }).where(eq(gstPayments.id, p.id));
  return {};
}

/** GET /gst/payments: newest business date first, then newest made (its microseconds kept, momentKey, as #325, so a page
 * never repeats or skips a payment made in the same millisecond), then id. */
export async function gstPaymentsPage(ctx: Ctx, input: In<typeof listGstPayments>): Promise<Out<typeof listGstPayments>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await accountsTx(ctx).select().from(gstPayments)
    .where(after([gstPayments.businessDate, gstPayments.createdAt, gstPayments.id], key && [key.date, key.at, key.id], 'desc'))
    .orderBy(desc(gstPayments.businessDate), desc(gstPayments.createdAt), desc(gstPayments.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ date: r.businessDate, at: r.createdAt, id: r.id }));
  return { items: page.map((r) => ({ id: r.id, number: r.number, businessDate: r.businessDate, cpin: r.cpin, cin: r.cin, accountId: r.accountId,
    igst: roundMoney(r.igst), cgst: roundMoney(r.cgst), sgst: roundMoney(r.sgst), cess: roundMoney(r.cess), amount: roundMoney(r.amount),
    cancelled: r.cancelledAt !== null })), next };
}
