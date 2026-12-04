import { openingBalancesApproval } from '@radcore/lib-stock/contract';
import { expect, it } from 'vitest';
import { DECIDE_MESSAGES, equityText, mayApprove, openingStatus, unitsText } from './opening-values.ts';

it('words every refusal a decision declares, bar the one whose own words name the line', () => {
  const unworded = (openingBalancesApproval.decide.errors ?? []).filter((code) => DECIDE_MESSAGES[code] === undefined);
  expect(unworded).toEqual(['opening_changed']);
});

it('offers Approve only for a current, pending request whose lines and values are on screen', () => {
  const all = { pending: true, changed: false, linesRead: true, seesCosts: true };
  expect(mayApprove(all)).toBe(true);
  for (const off of [{ pending: false }, { changed: true }, { linesRead: false }, { seesCosts: false }]) {
    expect(mayApprove({ ...all, ...off }), JSON.stringify(off)).toBe(false);
  }
});

it('calls a draft waiting, and shows each unit’s chassis beside its serial', () => {
  expect(openingStatus('draft')).toBe('Waiting for approval');
  expect(unitsText([{ serialNo: 'S1', chassisNo: 'C1' }, { serialNo: 'S2', chassisNo: null }])).toBe('S1 (chassis C1); S2');
});

it('says which side Opening Balance Equity takes, and nothing for a document that has no such total', () => {
  expect(equityText('1250.50')).toBe('₹1,250.50 credit');
  expect(equityText('-90.00')).toBe('₹90.00 debit');
  expect(equityText('0.00')).toBe('Nothing: the accounts balance');
  expect(equityText(null)).toBe('');
});
