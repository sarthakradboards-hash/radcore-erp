import { expect, it } from 'vitest';
import { newRate, rateSchema, rateToForm, type Rate } from './rate-values.ts';

const id = '00000000-0000-4000-8000-000000000001';
const filled = { ...newRate(id), rate: '1', rateNoPan: '20', singleLimit: '30000', source: 'Finance Act 2026', reason: 'New year' };
const paths = (v: unknown) => rateSchema.safeParse(v).error?.issues.map((i) => i.path.join('.')) ?? [];

it('sends an empty limit or note as none, and a new rate unconfirmed', () => {
  expect(rateSchema.parse(filled)).toMatchObject({ singleLimit: '30000', yearlyLimit: null, note: null, confirmed: false });
});

it('puts the contract’s rules on their boxes: the no-PAN rate, an excess row’s yearly limit, and a figure that isn’t one', () => {
  expect(paths({ ...filled, rate: '5', rateNoPan: '2' })).toEqual(['rateNoPan']);
  expect(paths({ ...filled, limitKind: 'excess' })).toEqual(['yearlyLimit']);
  expect(paths({ ...filled, rate: 'ten' })).toEqual(['rate']);
  expect(rateSchema.safeParse({ ...filled, rate: '101', rateNoPan: '101' }).error?.issues[0]?.message).toContain('from 0 to 100');
  expect(paths({ ...filled, yearlyLimit: 'lots' })).toEqual(['yearlyLimit']);
  expect(paths({ ...filled, sectionId: '', reason: '' })).toEqual(['sectionId', 'reason']);
});

it('reads a row back into the form, leaving the reason to be given again', () => {
  const row = { id, sectionId: id, sectionCode: '194C', effectiveFrom: '2026-04-01', rate: '1.000', rateNoPan: '20.000', singleLimit: '30000.00',
    yearlyLimit: null, limitKind: 'whole' as const, source: 'Act', note: null, confirmed: true };
  expect(rateToForm(row as unknown as Rate)).toMatchObject({ rate: '1', rateNoPan: '20', yearlyLimit: '', note: '', confirmed: true, reason: '' });
});
