// RAD-155's set-off (ADR-010 §7, F30), without a database.
import { dec, type Money } from '@radcore/lib-common';
import { describe, expect, it } from 'vitest';
import { setOff, type ByHead } from './set-off.ts';

const heads = (igst: string, cgst: string, sgst: string, cess = '0'): ByHead =>
  ({ igst: igst as Money, cgst: cgst as Money, sgst: sgst as Money, cess: cess as Money });
const nil = heads('0', '0', '0');
const flat = (s: ReturnType<typeof setOff>) => Object.entries(s.paid).flatMap(([from, to]) =>
  Object.entries(to).filter(([, v]) => !dec(v).isZero()).map(([h, v]) => `${from}→${h} ${v}`));

describe('setOff', () => {
  it('works F30: IGST credit first against IGST, then CGST up to its shortfall; cash CGST 2,000.00 and SGST 5,000.00', () => {
    const s = setOff({ liability: heads('10000', '6000', '6000'), reverseCharge: nil, credit: heads('12000', '2000', '1000') });
    expect(flat(s)).toEqual(['igst→igst 10000.00', 'igst→cgst 2000.00', 'cgst→cgst 2000.00', 'sgst→sgst 1000.00']);
    expect([s.cash, s.carried]).toEqual([heads('0.00', '2000.00', '5000.00', '0.00'), heads('0.00', '0.00', '0.00', '0.00')]);
  });

  it('works F30’s variant: IGST covers CGST’s 1,000.00 shortfall, then 1,000.00 of SGST’s; cash SGST 4,000.00 only', () => {
    const s = setOff({ liability: heads('10000', '6000', '6000'), reverseCharge: nil, credit: heads('12000', '5000', '1000') });
    expect(flat(s)).toEqual(['igst→igst 10000.00', 'igst→cgst 1000.00', 'igst→sgst 1000.00', 'cgst→cgst 5000.00', 'sgst→sgst 1000.00']);
    expect([s.cash, s.carried]).toEqual([heads('0.00', '0.00', '4000.00', '0.00'), heads('0.00', '0.00', '0.00', '0.00')]);
  });

  it('never pays SGST from CGST credit, nor the reverse, and carries what’s left', () => {
    const s = setOff({ liability: heads('0', '0', '3000'), reverseCharge: nil, credit: heads('0', '5000', '0') });
    expect([flat(s), s.cash.sgst, s.carried.cgst]).toEqual([[], '3000.00', '5000.00']);
  });

  it('pays IGST still owed from CGST credit, then SGST credit (step 4); cess only from cess', () => {
    const s = setOff({ liability: heads('3000', '0', '0', '500'), reverseCharge: nil, credit: heads('0', '1000', '1500', '200') });
    expect(flat(s)).toEqual(['cgst→igst 1000.00', 'sgst→igst 1500.00', 'cess→cess 200.00']);
    expect(s.cash).toEqual(heads('500.00', '0.00', '0.00', '300.00'));
  });

  it('pays reverse-charge tax in cash only, whatever credit there is', () => {
    const s = setOff({ liability: nil, reverseCharge: heads('0', '250', '250'), credit: heads('9000', '9000', '9000') });
    expect([flat(s), s.cash, s.carried]).toEqual([[], heads('0.00', '250.00', '250.00', '0.00'), heads('9000.00', '9000.00', '9000.00', '0.00')]);
  });
});
