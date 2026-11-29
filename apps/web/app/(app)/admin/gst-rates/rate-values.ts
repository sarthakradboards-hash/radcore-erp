// The GST rate form (RAD-99; ADR-010 §2, RAD-154): the contract's rate, with the supply kind always chosen and sent.
// Left out, the server reads a 0% rate as nil-rated, so correcting an exempt or non-GST row would change what it is.
import { dec, percentString } from '@radcore/lib-common';
import { setGstRate } from '@radcore/lib-gst/contract';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../decimal.ts';
import type { GstRate } from '../types.ts';

const KINDS = setGstRate.input.shape.supplyKind.unwrap().options;
type Kind = (typeof KINDS)[number];
const AT_ZERO = KINDS.filter((k) => k !== 'taxable');

/** Above 0%: true; 0%: false; not yet a percentage: undefined. */
const taxed = (rate: string) => (percentString().safeParse(rate.trim()).success ? dec(rate.trim()).gt(0) : undefined);

/** The kinds a typed rate can be, as the contract's rule has them; all of them until it is a percentage. */
export function kindsFor(rate: string): readonly Kind[] {
  const above = taxed(rate);
  return above === undefined ? KINDS : above ? ['taxable'] : AT_ZERO;
}

/** What the choice becomes when the rate changes: taxable above 0%; at 0% a choice still allowed stays, else none. */
export function kindAfter(rate: string, chosen: string): string {
  const above = taxed(rate);
  if (above === undefined) return chosen;
  if (above) return 'taxable';
  return chosen === 'taxable' ? '' : chosen;
}

// An empty note box is the contract's null.
// safeExtend keeps the contract's rule between the rate and the supply kind; extend throws on a refined object.
export const rateSchema = setGstRate.input.safeExtend({
  note: z.string().trim().transform((s) => (s === '' ? null : s)).pipe(setGstRate.input.shape.note),
  supplyKind: z.enum(KINDS, { error: t('admin.gst.kind.err') }),
});

/** A new rate, or a row's own values to correct; the reason is always the person's, now. */
export const rateDefaults = (row: GstRate | null, today: string) => ({
  hsn: row?.hsn ?? '', effectiveFrom: row?.effectiveFrom ?? today, rate: row === null ? '' : asWritten(row.rate),
  supplyKind: (row?.supplyKind ?? '') as Kind, source: row?.source ?? '', note: row?.note ?? '', reason: '',
});
