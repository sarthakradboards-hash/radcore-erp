// How one receipt or payment divides between the document it was started on and the party's other open ones (BRD AC-03).
import { dec, moneyString, sum } from '@radcore/lib-common';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

export type OpenDoc = { table: string; id: string; label: string; open: string };

const money = (a: string) => moneyString().safeParse(a).success;

/** The dialog's schema: its own boxes, and a box per other document, each empty or an amount within what's open on it, together within the amount. */
export const splitSchema = <S extends z.ZodRawShape>(others: readonly OpenDoc[], shape: S) =>
  z.object({ ...shape, split: z.array(z.string().trim()) }).superRefine((v, ctx) => {
    const { amount, split } = v as unknown as { amount: string; split: string[] };
    let fine = true;
    split.forEach((a, i) => {
      if (a === '') return;
      if (money(a) && dec(a).gt(0) && dec(a).lte(others[i]!.open)) return;
      fine = false;
      ctx.addIssue({ code: 'custom', path: ['split', i], message: t('books.pay.split.err.box') });
    });
    // A bad amount has its own message; comparing with it would throw.
    if (fine && money(amount) && sum(split.filter((a) => a !== '')).gt(amount)) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: t('books.pay.split.err.over') });
    }
  });

/** What the document started on gets: the amount less the others', never more than it owes and never below nothing. */
export function paymentSplit(amount: string, split: readonly string[], due: string): string {
  if (!money(amount.trim())) return '0.00';
  const rest = dec(amount.trim()).minus(sum(split.map((a) => a.trim()).filter(money)));
  return (rest.lte(0) ? dec('0') : rest.gt(due) ? dec(due) : rest).toFixed(2);
}
