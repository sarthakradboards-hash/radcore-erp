// GST paid into the portal's cash ledger (M5-07, RAD-164; ADR-010 §8), re-exported by ./contract: a challan paid from a
// bank account, by head, posting Dr GST Cash Ledger, Cr the bank. Like every contract file it imports only zod and
// lib-common (D5).
import { dateString, dec, defineContract, idString, listInput, listOf, moneyString } from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const heads = { igst: moneyString(), cgst: moneyString(), sgst: moneyString(), cess: moneyString() };
const gstPayment = z.object({ id: idString(), number: z.string(), businessDate: dateString(), cpin: z.string(), cin: z.string(),
  accountId: idString(), ...heads, amount: moneyString() });

/** POST /gst/payments (payments:write): a challan paid, its CPIN and the CIN the bank gave for it, the day, the bank
 * account and the amount by head. Recorded once paid, so the CIN is known (auditor-2 on #493). */
export const recordGstPayment = defineContract({
  method: 'POST', path: '/gst/payments', auth: 'session', perm: 'payments:write', tx: write,
  input: z.object({ businessDate: dateString(), cpin: z.string().regex(/^[0-9]{14}$/, 'A CPIN is 14 digits'),
    cin: z.string().regex(/^[0-9]{14}[A-Z0-9]{4}$/, 'A CIN is the CPIN and the bank’s 4-character code'), accountId: idString(), ...heads })
    // Only once every head is money: a refine runs even when a field failed, and dec('ten') throws (e2e-playwright on #493, as #489).
    .refine((p) => ![p.igst, p.cgst, p.sgst, p.cess].every((x) => moneyString().safeParse(x).success)
      || [p.igst, p.cgst, p.sgst, p.cess].some((x) => !dec(x).isZero()), { path: ['igst'], message: 'Enter what was paid under a head' }),
  output: z.object({ id: idString(), number: z.string() }),
  errors: ['date_in_future', 'period_locked', 'month_filed', 'year_not_open', 'unknown_account', 'account_inactive', 'not_money_account', 'not_bank_account',
    'series_full', 'cpin_used'],
  dbErrors: { '23505:ux_gst_payments_cpin': { code: 'cpin_used', message: 'A payment with this CPIN is already recorded' } },
});

/** GET /gst/payments (payments:read): newest first. */
export const listGstPayments = defineContract({
  method: 'GET', path: '/gst/payments', auth: 'session', perm: 'payments:read', tx: read,
  input: listInput(z.object({})), output: listOf(gstPayment),
});
