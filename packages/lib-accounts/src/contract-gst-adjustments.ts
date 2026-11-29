// A month's 3B adjustments (M5-06, RAD-155; ADR-010 §6), re-exported by ./contract: 4(B)(2)'s reversals of credit and
// 4(D)(1)'s reclaims, entered by a person with a reason, on the month's draft 3B until it's filed. Like every contract
// file it imports only zod and lib-common (D5).
import { dec, defineContract, idString, listOf, moneyString, reason } from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const monthString = () => z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Enter a month as YYYY-MM');
const kind = z.enum(['reversal', 'reclaim']);
const heads = { igst: moneyString(), cgst: moneyString(), sgst: moneyString(), cess: moneyString() };

/** GET /gst/adjustments (gst:returns): the month's adjustments, oldest first. */
export const listGstAdjustments = defineContract({
  method: 'GET', path: '/gst/adjustments', auth: 'session', perm: 'gst:returns', tx: read,
  input: z.object({ month: monthString() }),
  output: listOf(z.object({ id: idString(), month: monthString(), kind, ...heads, reason: z.string() })),
});

/** POST /gst/adjustments (gst:file): a reversal (4(B)(2)) or reclaim (4(D)(1)) on a month's 3B not yet filed, by head. */
export const addGstAdjustment = defineContract({
  method: 'POST', path: '/gst/adjustments', auth: 'session', perm: 'gst:file', tx: write,
  input: z.object({ month: monthString(), kind, ...heads, reason: reason() })
    // Only once every head is money (#489, #493): a refine runs even when a field failed, and dec() throws on 'ten'.
    .refine((a) => ![a.igst, a.cgst, a.sgst, a.cess].every((x) => moneyString().safeParse(x).success)
      || [a.igst, a.cgst, a.sgst, a.cess].some((x) => !dec(x).isZero()), { path: ['igst'], message: 'Enter an amount under a head' }),
  output: z.object({ id: idString() }),
  errors: ['already_filed', 'reclaim_exceeds_reversed'],
});

/** DELETE /gst/adjustments/:id (gst:file): one taken off its month's 3B before it's filed. */
export const removeGstAdjustment = defineContract({
  method: 'DELETE', path: '/gst/adjustments/:id', auth: 'session', perm: 'gst:file', tx: write,
  input: z.object({ id: idString() }), output: z.object({}),
  errors: ['already_filed'],
});
