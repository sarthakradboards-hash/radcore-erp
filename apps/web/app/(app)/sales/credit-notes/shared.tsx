'use client';
// What the credit notes screens share (RAD-125): the row types read off lib-sales' contract, the refusals in each dialog's own
// words.
import type { getCreditNote, listCreditNotes } from '@radcore/lib-sales/contract';
import type { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';
import { SALES_MESSAGES } from '../shared.tsx';

export const CREDIT_STATUSES = ['draft', 'posted', 'cancelled'] as const;
export type CreditRow = z.output<typeof listCreditNotes.output>['items'][number];
export type CreditNote = z.output<typeof getCreditNote.output>;

/** The date refusal means something different on a note and on its cancellation, so each dialog names its own (as the invoice's do). */
export const CREDIT_MESSAGES: Partial<Record<string, string>> = { ...SALES_MESSAGES, date_before_source: t('sales.credit.err.date_before_source'),
  no_gst_rate: t('sales.err.no_gst_rate'), not_a_rejects_place: t('sales.return.place.held'), condition_required: t('sales.return.condition.required') };
/** An opening invoice's note is held to the cut-over, not to its invoice's date. */
export const OPENING_CREDIT_MESSAGES: Partial<Record<string, string>> = { ...CREDIT_MESSAGES, date_before_source: t('sales.credit.opening.err.date'),
  not_on_source: t('sales.credit.opening.err.line') };
/** A note still applied or refunded is freed by reversing that, which is not an invoice's "payments or credits" (e2e-2 on #327). */
export const CREDIT_CANCEL_MESSAGES: Partial<Record<string, string>> = {
  ...SALES_MESSAGES, date_before_source: t('sales.credit.err.cancel_date'), still_applied: t('sales.credit.err.still_applied'),
};
