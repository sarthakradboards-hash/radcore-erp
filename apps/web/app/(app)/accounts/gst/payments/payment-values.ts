// A GST payment's form and wording (RAD-169 on RAD-164's routes, ADR-010 §8): a paid challan's CPIN and CIN, its date, the
// bank account and the amount under each head. A head left blank is 0. The server posts it and judges it.
import { indiaDate } from '@radcore/lib-common';
import { recordGstPayment, type listGstPayments } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { t } from '../../../../../lib/i18n/index.ts';

export type GstPayment = z.output<typeof listGstPayments.output>['items'][number];
export const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;

const CODES = ['date_in_future', 'period_locked', 'month_filed', 'year_not_open', 'unknown_account', 'account_inactive', 'not_money_account',
  'not_bank_account', 'series_full', 'cpin_used'] as const;
/** The payment's refusals in the screen's words, for Form's `messages`. */
export const PAYMENT_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`gst.pay.err.${c}`)]));

const CANCEL_CODES = ['not_posted', 'date_before_source', 'date_in_future', 'period_locked', 'month_filed', 'year_not_open',
  'already_reversed', 'bank_matched', 'cash_ledger_short'] as const;
/** The cancel's refusals in the screen's words. */
export const CANCEL_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CANCEL_CODES.map((c) => [c, t(`gst.pay.err.${c}`)]));

const shape = recordGstPayment.input.shape;
const required = (message: string) => z.string().trim().min(1, message);
const head = z.string().trim().transform((v) => (v === '' ? '0' : v)).pipe(shape.igst);
// Text, not dec(): a refine runs even when a head failed its own check, and dec('ten') throws.
const isZero = (v: string) => /^0+(\.0+)?$/.test(v);

export const paymentSchema = z.object({
  businessDate: required(t('gst.pay.err.noDate')).pipe(shape.businessDate),
  cpin: z.string().trim().regex(/^[0-9]{14}$/, t('gst.pay.err.cpin')),
  cin: z.string().trim().toUpperCase().regex(/^[0-9]{14}[A-Z0-9]{4}$/, t('gst.pay.err.cin')),
  accountId: required(t('gst.pay.err.noAccount')).pipe(shape.accountId),
  igst: head, cgst: head, sgst: head, cess: head,
}).refine((p) => !HEADS.every((h) => isZero(p[h])), { path: ['igst'], error: t('gst.pay.err.noAmount') })
  // The CIN is the CPIN and the bank’s code (the hint); the server checks only its shape, so a mistyped one stops here.
  .refine((p) => p.cin.startsWith(p.cpin), { path: ['cin'], error: t('gst.pay.err.cinCpin') });
export type PaymentInput = z.input<typeof paymentSchema>;
export const newPayment = (): PaymentInput => ({ businessDate: indiaDate(new Date()), cpin: '', cin: '', accountId: '',
  igst: '', cgst: '', sgst: '', cess: '' });
