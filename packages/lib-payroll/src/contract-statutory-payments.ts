// lib-payroll's payments over of PF, ESIC, PT, LWF and salary TDS (ADR-014 §7, RAD-237). A payment is for one scheme and one
// payroll month, from a bank account, with its challan number; it posts Dr the payable, Cr the bank. D-20: a scheme's total can
// show one person's pay when few people are covered, so such a month's figures are hidden without pay:read. Like every
// contract file it imports only zod and lib-common (D5).
import { dateString, defineContract, idString, listInput, listOf, moneyString } from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const POSTING = ['year_not_open', 'period_locked', 'month_filed', 'account_inactive'] as const;
export const SCHEMES = ['pf', 'esic', 'pt', 'lwf', 'tds'] as const;
const scheme = z.enum(SCHEMES);
const monthString = () => z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, 'Enter a month as YYYY-MM');

/** What each scheme and approved month owes, what has been paid and what is left. `hidden` months show no figures: fewer than
 * `payroll.min_batch` people are covered, and the viewer lacks pay:read. */
export const listStatutoryDues = defineContract({
  method: 'GET', path: '/payroll/statutory-dues', auth: 'session', perm: 'payroll:pay', tx: read, input: z.object({}),
  output: z.object({ items: z.array(z.object({ scheme, month: monthString(), people: z.number().int(), hidden: z.boolean(),
    owed: moneyString().nullable(), paid: moneyString().nullable(), left: moneyString().nullable() })) }),
});

const payment = z.object({ id: idString(), number: z.string(), scheme, month: monthString(), businessDate: dateString(), accountId: idString(),
  challanNumber: z.string(), amount: moneyString(), cancelled: z.boolean() });

/** GET /payroll/statutory-payments: newest first. */
export const listStatutoryPayments = defineContract({
  method: 'GET', path: '/payroll/statutory-payments', auth: 'session', perm: 'payroll:pay', tx: read, input: listInput(z.object({})), output: listOf(payment),
});

/** Records a payment over, never more than is still owed for that scheme and month (`over_owed`; `nothing_owed` when none is). */
export const payStatutory = defineContract({
  method: 'POST', path: '/payroll/statutory-payments', auth: 'session', perm: 'payroll:pay', tx: write,
  input: z.object({ scheme, month: monthString(), accountId: idString(), businessDate: dateString(),
    challanNumber: z.string().trim().min(1, 'Enter the challan number').max(40), amount: moneyString() }),
  output: z.object({ id: idString(), number: z.string() }),
  errors: ['date_in_future', 'not_bank_account', 'nothing_owed', 'over_owed', 'batch_too_small', 'unknown_account', 'not_money_account', 'series_full',
    'challan_used', ...POSTING],
  dbErrors: { '23505:ux_statutory_payments_challan': { code: 'challan_used', message: 'A payment with this challan number is already recorded' } },
});

/** A payment recorded wrongly, mirrored on the day given: its own document, never a reversal of its entry. */
export const cancelStatutoryPayment = defineContract({
  method: 'POST', path: '/payroll/statutory-payments/:id/cancel', auth: 'session', perm: 'payroll:pay', tx: write,
  input: z.object({ id: idString(), businessDate: dateString(), reason: z.string().trim().min(1, 'Say why').max(500) }),
  output: z.object({}),
  errors: ['not_posted', 'date_before_source', 'date_in_future', 'already_reversed', 'bank_matched', ...POSTING],
  dbErrors: { 'RA006:bank_matched': { code: 'bank_matched', message: 'This is matched to the bank statement: unmatch it first' } },
});
