// GST paid into the portal's cash ledger (M5-07, RAD-164; ADR-010 §8, §13): a challan from a bank account, by head,
// posting Dr GST Cash Ledger, Cr the bank (`gst_payment`). 3B's set-off spends it at the month's settlement (PR 2).
//   locks (ADR-010 §13): ADR-009 §7's step 1 FOR SHARE (holdPeriod) → the payment → the journal's series, then its own
import { accountsTx, after, gstPayments } from '@radcore/db/accounts';
import { dec, indiaDate, roundMoney } from '@radcore/lib-common';
import { AppError, decodeCursor, defineSeries, encodeCursor, holdSeries, momentKey, nextNumber, type Ctx } from '@radcore/lib-platform';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { cancelGstPayment, listGstPayments, recordGstPayment } from '../contract-gst-payments.ts';
import { refuseIfMatched } from './bank-matching.ts';
import { cashLedger } from './gst-settlement.ts';
import { holdPeriod, JOURNAL_SERIES, postEntry, reverseEntry } from './journal.ts';
import { lockPeriodForMove } from './period-lock.ts';
import { moneyAccount } from './payments.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** GST payments' numbers: GP/YY-YY/NNNN. */
export const GST_PAYMENT_SERIES = defineSeries('accounts.gst_payment', 'GP', { label: 'GST payments' });
const refuseAt = (code: string, message: string, path: (string | number)[]) => new AppError(code, message, [{ path, code, message }]);

/** POST /gst/payments. */
export async function payGst(ctx: Ctx, p: In<typeof recordGstPayment>): Promise<Out<typeof recordGstPayment>> {
  if (p.businessDate > indiaDate(new Date())) throw refuseAt('date_in_future', 'The date is after today', ['businessDate']);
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
  if (c.businessDate > indiaDate(new Date())) throw refuseAt('date_in_future', 'The date is after today', ['businessDate']);
  await lockPeriodForMove(ctx, 'filed');
  await holdPeriod(ctx, c.businessDate);
  const tx = accountsTx(ctx);
  const [p] = await tx.select().from(gstPayments).where(eq(gstPayments.id, c.id)).limit(1).for('update');
  if (p === undefined) throw new AppError('not_found', 'There’s no such GST payment');
  if (p.cancelledAt !== null || p.postedEntryId === null) throw new AppError('not_posted', 'Only a posted GST payment is cancelled');
  if (c.businessDate < p.businessDate) throw refuseAt('date_before_source', 'A cancellation is dated on or after what it cancels', ['businessDate']);
  const left = await cashLedger(ctx);
  const short = (['igst', 'cgst', 'sgst', 'cess'] as const).filter((h) => dec(left[h]).minus(dec(p[h])).isNegative());
  if (short.length > 0) {
    throw new AppError('cash_ledger_short', `A filed 3B’s settlement has used this payment’s ${short.map((h) => h.toUpperCase()).join(', ')}: `
      + 'undo that filing first');
  }
  await refuseIfMatched(ctx, p.postedEntryId);
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const mirror = await reverseEntry(ctx, { entryId: p.postedEntryId, businessDate: c.businessDate, reason: c.reason });
  await tx.update(gstPayments).set({ cancelledAt: new Date(), cancelReason: c.reason, cancelEntryId: mirror.id }).where(eq(gstPayments.id, p.id));
  return {};
}

// Its microseconds kept (momentKey, as #325), so a page never repeats or skips a payment made in the same millisecond.
const PAGE_KEY = z.object({ date: z.iso.date(), at: momentKey(), id: z.uuid() });
/** GET /gst/payments: newest business date first, then newest made, then id. */
export async function gstPaymentsPage(ctx: Ctx, input: In<typeof listGstPayments>): Promise<Out<typeof listGstPayments>> {
  const key = input.after === undefined ? undefined : decodeCursor(PAGE_KEY, input.after);
  const rows = await accountsTx(ctx).select().from(gstPayments)
    .where(after([gstPayments.businessDate, gstPayments.createdAt, gstPayments.id], key && [key.date, key.at, key.id], 'desc'))
    .orderBy(desc(gstPayments.businessDate), desc(gstPayments.createdAt), desc(gstPayments.id)).limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return { items: page.map((r) => ({ id: r.id, number: r.number, businessDate: r.businessDate, cpin: r.cpin, cin: r.cin, accountId: r.accountId,
    igst: roundMoney(r.igst), cgst: roundMoney(r.cgst), sgst: roundMoney(r.sgst), cess: roundMoney(r.cess), amount: roundMoney(r.amount),
    cancelled: r.cancelledAt !== null })),
    next: rows.length > input.limit && last ? encodeCursor({ date: last.businessDate, at: last.createdAt, id: last.id }) : null };
}
