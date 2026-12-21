// How one receipt or payment divides between the document it was started on and the party's other open ones (BRD AC-03).
import { dec, moneyString, sum } from '@radcore/lib-common';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

export type OpenDoc = { table: string; id: string; label: string; open: string; date: string };
// One save applies to at most this many documents (allocatePayment's contract).
const MOST_LINES = 50;

const money = (a: string) => moneyString().safeParse(a).success;

/** The dialog's schema: its own boxes, and a box per other document, each empty or an amount within what's open on it, together within the
 * amount. What the server would refuse when applying (a date before a document's, too many documents) is refused here, before money is saved. */
export const splitSchema = <S extends z.ZodRawShape>(others: readonly OpenDoc[], doc: { date: string; due: string }, shape: S) =>
  z.object({ ...shape, split: z.array(z.string().trim()) }).superRefine((v, ctx) => {
    const { amount, split, businessDate } = v as unknown as { amount: string; split: string[]; businessDate: string };
    let fine = true;
    split.forEach((a, i) => {
      if (a === '') return;
      const within = money(a) && dec(a).gt(0) && dec(a).lte(others[i]!.open);
      if (within && businessDate >= others[i]!.date) return;
      fine = false;
      ctx.addIssue({ code: 'custom', path: ['split', i], message: t(within ? 'books.pay.split.err.date' : 'books.pay.split.err.box') });
    });
    // A bad amount has its own message; comparing with it would throw.
    if (fine && money(amount) && sum(split.filter((a) => a !== '')).gt(amount)) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: t('books.pay.split.err.over') });
    }
    if (!fine || !money(amount)) return;
    const first = dec(paymentSplit(amount, split, doc.due)).gt(0);
    if (first && businessDate < doc.date) ctx.addIssue({ code: 'custom', path: ['businessDate'], message: t('books.pay.split.err.date') });
    if (split.filter((a) => a !== '').length + (first ? 1 : 0) > MOST_LINES) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: t('books.pay.split.err.many') });
    }
  });

/** What the document started on gets: the amount less the others', never more than it owes and never below nothing. */
export function paymentSplit(amount: string, split: readonly string[], due: string): string {
  if (!money(amount.trim())) return '0.00';
  const rest = dec(amount.trim()).minus(sum(split.map((a) => a.trim()).filter(money)));
  return (rest.lte(0) ? dec('0') : rest.gt(due) ? dec(due) : rest).toFixed(2);
}
