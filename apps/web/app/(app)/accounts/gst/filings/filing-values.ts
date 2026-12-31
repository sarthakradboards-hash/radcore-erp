// Marking a GST return filed and undoing it (RAD-169 on RAD-156's routes; ADR-009 §5): the form, the refusals in words,
// and what an undo request asks (its approval's version). The server judges which month may be marked or undone.
import { moneyString } from '@radcore/lib-common';
import { markGstFiling, type listGstFilings } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { t } from '../../../../../lib/i18n/index.ts';

export type Filing = z.output<typeof listGstFilings.output>['items'][number];
export const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
export const returnName = (r: Filing['return']) => t(`gst.fil.return.${r}`);

const MARK_CODES = ['month_not_ended', 'filing_gap', 'filing_before_start', 'filing_start_not_set', 'already_filed', 'date_in_future', 'filed_before_month_end',
  'filing_before_cut_over', 'credit_time_barred', 'cash_ledger_short', 'reclaim_exceeds_reversed', 'period_locked', 'month_filed', 'year_not_open', 'account_inactive', 'series_full'] as const;
export const MARK_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(MARK_CODES.map((c) => [c, t(`gst.fil.err.${c}`)]));
// Asking to undo, and deciding it: the engine's own refusals (D-06) among them.
const UNDO_CODES = ['filing_undone', 'not_latest_filing', 'credit_time_barred', 'cash_ledger_short', 'reclaim_exceeds_reversed', 'period_locked', 'month_filed', 'year_not_open',
  'account_inactive', 'series_full', 'own_request', 'approver_too_new', 'version_changed', 'not_pending'] as const;
export const UNDO_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(UNDO_CODES.map((c) => [c, t(`gst.fil.err.${c}`)]));

const shape = markGstFiling.input.shape;
const required = (message: string) => z.string().trim().min(1, message);
const amount = z.string().trim().transform((v) => (v === '' ? '0' : v)).pipe(moneyString());
const heads = z.object({ igst: amount, cgst: amount, sgst: amount, cess: amount });
// Text, not dec(): this runs on what passed the money check only, and a blank is '0' by now.
const anyPaid = (h: z.output<typeof heads>) => HEADS.some((k) => !/^0+(\.0+)?$/.test(h[k]));

export const markSchema = z.object({
  return: shape.return,
  month: required(t('gst.fil.err.noMonth')).pipe(shape.month),
  arn: required(t('gst.fil.err.noArn')).pipe(shape.arn),
  filedOn: required(t('gst.fil.err.noDate')).pipe(shape.filedOn),
  interest: heads, lateFee: heads,
// Interest and late fee are 3B's (table 5.1), and are left out when nothing was paid under any head.
}).transform(({ interest, lateFee, ...f }) => ({ ...f,
  ...(f.return === 'gstr3b' && anyPaid(interest) ? { interest } : {}),
  ...(f.return === 'gstr3b' && anyPaid(lateFee) ? { lateFee } : {}) }));
export type MarkInput = z.input<typeof markSchema>;
const blank = { igst: '', cgst: '', sgst: '', cess: '' };
export const newFiling = (month: string, today: string): MarkInput =>
  ({ return: 'gstr1', month, arn: '', filedOn: today, interest: { ...blank }, lateFee: { ...blank } });

/** A `gst-filing-undo` approval's version (lib-accounts' filingUndoSpec): what approving it does. */
const undoVersion = z.object({ return: shape.return, month: z.iso.date(), reason: z.string(), through: z.iso.date().nullable() });
export const readUndo = (version: unknown): z.output<typeof undoVersion> | null => undoVersion.safeParse(version).data ?? null;
