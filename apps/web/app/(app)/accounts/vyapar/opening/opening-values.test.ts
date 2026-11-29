import { openingBalancesApproval } from '@radcore/lib-stock/contract';
import { expect, it } from 'vitest';
import { DECIDE_MESSAGES, mayApprove, openingStatus, unitsText } from './opening-values.ts';

it('words every refusal a decision declares, bar the one whose own words name the line', () => {
  for (const code of openingBalancesApproval.decide.errors ?? []) {
    if (code === 'opening_changed') expect(DECIDE_MESSAGES[code]).toBeUndefined();
    else expect(DECIDE_MESSAGES[code], code).toBeTruthy();
  }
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
