// A TDS rate's form (RAD-168 on RAD-158's setTdsRate, ADR-009 §4): a section's rate from a date, or that date's row put
// right, with the reason. An empty limit or note is none. What's sent is checked by the contract's own input, so the
// no-PAN rate is at least the rate and an "excess" row names its yearly limit. The figures are the person's own.
import { setTdsRate, type listTdsRates } from '@radcore/lib-accounts/contract';
import { indiaDate, moneyString, percentString } from '@radcore/lib-common';
import { z } from 'zod';
import { t } from '../../../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../../../admin/decimal.ts';

export type Rate = z.output<typeof listTdsRates.output>['items'][number];

/** The route's one refusal, in the screen's words. */
export const RATE_MESSAGES: Partial<Record<string, string>> = { unknown_section: t('books.tds.err.unknown_section') };

const required = (message: string) => z.string().trim().min(1, message);
const orNull = (v: string) => (v === '' ? null : v);
// Each figure is checked on its own box first: the contract's own rule across the two rates throws on one that isn't a number.
const percent = (empty: string) => required(empty).refine((v) => percentString().safeParse(v).success, t('books.tds.err.percent'));
const limit = () => z.string().trim().refine((v) => v === '' || moneyString().safeParse(v).success, t('books.tds.err.money'));

const fields = z.object({
  sectionId: required(t('books.tds.err.section')), effectiveFrom: required(t('books.tds.err.from')),
  rate: percent(t('books.tds.err.rate')), rateNoPan: percent(t('books.tds.err.rateNoPan')),
  singleLimit: limit(), yearlyLimit: limit(), limitKind: z.enum(['whole', 'excess']),
  source: required(t('books.tds.err.source')), note: z.string().trim(), confirmed: z.boolean(),
  reason: required(t('books.tds.err.reason')),
});

export const rateSchema = fields.transform((v, ctx): z.output<typeof setTdsRate.input> => {
  const r = setTdsRate.input.safeParse({ ...v, singleLimit: orNull(v.singleLimit), yearlyLimit: orNull(v.yearlyLimit), note: orNull(v.note) });
  if (r.success) return r.data;
  for (const issue of r.error.issues) ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  return z.NEVER;
});
export type RateInput = z.input<typeof fields>;

/** A new rate starts today, unconfirmed, until someone says the CA has confirmed it. */
export const newRate = (sectionId: string): RateInput => ({
  sectionId, effectiveFrom: indiaDate(new Date()), rate: '', rateNoPan: '', singleLimit: '', yearlyLimit: '', limitKind: 'whole', source: '', note: '',
  confirmed: false, reason: '',
});

/** A row, back into the form to be put right. The reason is this change's own, so it starts empty. */
export const rateToForm = (r: Rate): RateInput => ({
  sectionId: r.sectionId, effectiveFrom: r.effectiveFrom, rate: asWritten(r.rate), rateNoPan: asWritten(r.rateNoPan),
  singleLimit: r.singleLimit === null ? '' : asPrice(r.singleLimit), yearlyLimit: r.yearlyLimit === null ? '' : asPrice(r.yearlyLimit),
  limitKind: r.limitKind, source: r.source, note: r.note ?? '', confirmed: r.confirmed, reason: '',
});
