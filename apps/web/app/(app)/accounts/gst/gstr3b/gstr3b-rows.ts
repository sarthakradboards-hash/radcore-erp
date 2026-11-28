// What the GSTR-3B screen shapes for table 6.1 (RAD-169 on RAD-155's getGstr3b). Every figure is the server's.
import type { getGstr3b } from '@radcore/lib-gst/contract';
import type { z } from 'zod';

type T61 = z.output<typeof getGstr3b.output>['t61'];
export const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;

/** 6.1 by tax head: the tax, what each credit head paid of it (the server's `paid` is credit head first, then tax head),
 * the reverse-charge tax, and the cash. */
export function paymentRows(t61: T61) {
  return HEADS.map((head) => ({ head, amounts: [
    t61.liability[head], ...HEADS.map((credit) => t61.paid[credit][head]), t61.reverseCharge[head], t61.cash[head],
  ] }));
}
