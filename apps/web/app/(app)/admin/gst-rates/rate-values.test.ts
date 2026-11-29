import { expect, it } from 'vitest';
import type { GstRate } from '../types.ts';
import { kindAfter, kindsFor, rateDefaults, rateSchema } from './rate-values.ts';

const row = { id: '0190a000-0000-7000-8000-000000000001', hsn: '0401', effectiveFrom: '2026-04-01', rate: '0.000', source: 'Made-up',
  note: null, supplyKind: 'exempt' } as GstRate; // the cast: a rate is a branded string

// auditor-3 on #548: the form sent no supplyKind, so correcting an exempt or non-GST row made it nil-rated.
it('keeps a corrected row’s supply kind and sends it', () => {
  expect(rateSchema.parse({ ...rateDefaults(row, '2026-11-30'), reason: 'A typo in the source' }))
    .toMatchObject({ rate: '0', supplyKind: 'exempt' });
});

it('starts a new rate with no supply kind, and won’t save a 0% rate without one', () => {
  const typed = { ...rateDefaults(null, '2026-11-30'), hsn: '0401', rate: '0', source: 'Made-up', reason: 'New' };
  expect(rateSchema.safeParse(typed).error?.issues[0]?.path).toEqual(['supplyKind']);
});

it('offers only taxable above 0%, and nil, exempt or non-GST at 0%', () => {
  expect(kindsFor('18')).toEqual(['taxable']);
  expect(kindsFor('0.00')).toEqual(['nil', 'exempt', 'non_gst']);
  expect(kindsFor('ten')).toHaveLength(4);
});

it('moves the choice with the rate, keeping one still allowed', () => {
  expect(kindAfter('18', 'exempt')).toBe('taxable');
  expect(kindAfter('0', 'taxable')).toBe('');
  expect(kindAfter('0', 'non_gst')).toBe('non_gst');
  expect(kindAfter('', 'exempt')).toBe('exempt');
});

it('agrees with the contract’s own rule, and answers a word typed as a rate without throwing', () => {
  const typed = { ...rateDefaults(row, '2026-11-30'), reason: 'x' };
  expect(rateSchema.safeParse({ ...typed, supplyKind: 'taxable' }).success).toBe(false);
  expect(rateSchema.safeParse({ ...typed, rate: '5' }).success).toBe(false);
  expect(rateSchema.safeParse({ ...typed, rate: 'ten' }).success).toBe(false);
});
