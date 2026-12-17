// RAD-217 (ADR-014 §8, RC-167): each statutory rule pinned by hand, below, at and above its ceiling and across a rate change.
import { describe, expect, it } from 'vitest';
import { type Rates, statutoryFor } from './statutory.ts';

const row = { confirmed: true };
const pf = (effectiveFrom: string, ceiling: string, ee = '12.000000') => ({ ...row, id: effectiveFrom, effectiveFrom, employeeRate: ee, employerEpfRate: '3.670000',
  employerEpsRate: '8.330000', edliRate: '0.500000', adminRate: '0.500000', wageCeiling: ceiling });
const rates: Rates = {
  pf: [pf('2014-09-01', '15000.00'), pf('2026-01-01', '20000.00', '10.000000')],
  esic: [{ ...row, id: 'e', effectiveFrom: '2019-07-01', employeeRate: '0.750000', employerRate: '3.250000', wageLimit: '21000.00' }],
  pt: [{ ...row, id: 'p1', state: '27', effectiveFrom: '2000-04-01', grossFrom: '0.00', grossTo: '7500.00', amount: '0.00', februaryAmount: null },
    { ...row, id: 'p2', state: '27', effectiveFrom: '2000-04-01', grossFrom: '7500.01', grossTo: '10000.00', amount: '175.00', februaryAmount: null },
    { ...row, id: 'p3', state: '27', effectiveFrom: '2000-04-01', grossFrom: '10000.01', grossTo: null, amount: '200.00', februaryAmount: '300.00' }],
  lwf: [{ ...row, id: 'l', state: '27', effectiveFrom: '2000-04-01', employeeAmount: '25.00', employerAmount: '75.00', months: '6,12' }],
};
const who = (month: string, basic: string, over: Partial<Parameters<typeof statutoryFor>[1]> = {}) => statutoryFor(rates, { month, end: `${month}-28`, state: '27', joinedOn: null, basic, hra: '0.00',
  otherAllowances: '0.00', salary: [{ fromDate: '2025-01-01', basic, hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: false }], ...over });

describe('PF', () => {
  it('is on the basic up to the ceiling, rounded each to the nearest rupee, EPF being the 12% less EPS', () => {
    for (const [basic, ee, eps, epf] of [['14999.00', '1800.00', '1249.00', '551.00'], ['15000.00', '1800.00', '1250.00', '550.00'], ['40000.00', '1800.00', '1250.00', '550.00']] as const) {
      const f = who('2025-10', basic).figures;
      expect([f.pfEmployee, f.pfEps, f.pfEpf]).toEqual([basic === '14999.00' ? '1800.00' : ee, eps, epf]);
    }
  });
  it('is on the full basic when the salary row says so, and a new rate applies from its date', () => {
    // On the full basic only the employee's 12%, the employer's whole 12% and the admin charge grow; EPS and EDLI stay on the 15,000 ceiling.
    const full = who('2025-10', '40000.00', { salary: [{ fromDate: '2025-01-01', basic: '40000.00', hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: true }] }).figures;
    expect([full.pfEmployee, full.pfEps, full.pfEpf, full.pfEdli, full.pfAdmin]).toEqual(['4800.00', '1250.00', '3550.00', '75.00', '200.00']);
    // Someone outside EPS: the employer's whole 12% of the capped wage is EPF.
    expect(who('2025-10', '20000.00', { epsMember: false }).figures).toMatchObject({ pfEps: '0.00', pfEpf: '1800.00', pfEdli: '75.00' });
    expect(who('2025-12', '40000.00').figures.pfEmployee).toBe('1800.00');
    expect(who('2026-01', '40000.00').figures.pfEmployee).toBe('2000.00');
  });
});

describe('ESIC', () => {
  it('covers up to the limit for the whole period and rounds both shares up', () => {
    expect(who('2025-10', '21000.00').figures).toMatchObject({ esicEmployee: '158.00', esicEmployer: '683.00' });
    expect(who('2025-10', '21000.01').figures.esicEmployee).toBe('0.00');
    // A raise above the limit mid-period doesn't uncover them: October's salary row decides until March.
    const raised = who('2025-12', '30000.00', { salary: [{ fromDate: '2025-01-01', basic: '20000.00', hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: false },
      { fromDate: '2025-11-01', basic: '30000.00', hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: false }] });
    expect(raised.figures.esicEmployee).toBe('225.00');
    expect(who('2026-04', '30000.00', { salary: [{ fromDate: '2025-11-01', basic: '30000.00', hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: false }] }).figures.esicEmployee).toBe('0.00');
  });
});

describe('PT and LWF', () => {
  it('follow the slab, February’s own amount, and the months listed', () => {
    expect([7500, 7500.01, 10000, 10000.01].map((g) => who('2025-10', g.toFixed(2)).figures.pt)).toEqual(['0.00', '175.00', '175.00', '200.00']);
    expect(who('2026-02', '20000.00').figures.pt).toBe('300.00');
    expect(who('2025-06', '20000.00').figures).toMatchObject({ lwfEmployee: '25.00', lwfEmployer: '75.00' });
    expect(who('2025-07', '20000.00').figures.lwfEmployee).toBe('0.00');
  });
  it('a state with no rows, a missing state or an unconfirmed row stops an approval; a confirmed row of 0 is a state with neither', () => {
    expect(who('2025-10', '20000.00', { state: '24' }).unchecked).toEqual(['professional tax of state 24', 'LWF of state 24']);
    const none = { ...rates, pt: [...rates.pt, { ...row, id: 'n1', state: '24', effectiveFrom: '2000-04-01', grossFrom: '0.00', grossTo: null, amount: '0.00', februaryAmount: null }],
      lwf: [...rates.lwf, { ...row, id: 'n2', state: '24', effectiveFrom: '2000-04-01', employeeAmount: '0.00', employerAmount: '0.00', months: '12' }] };
    expect(statutoryFor(none, { month: '2025-12', end: '2025-12-28', state: '24', joinedOn: null, basic: '20000.00', hra: '0.00', otherAllowances: '0.00', salary: [] }))
      .toMatchObject({ figures: { pt: '0.00', lwfEmployee: '0.00' }, unchecked: [] });
    // Nothing earned, nothing due: LWF and PT aren't taken from someone with no pay this month, and an exempt person pays no PT.
    expect(who('2025-12', '0.00').figures).toMatchObject({ pt: '0.00', lwfEmployee: '0.00', lwfEmployer: '0.00' });
    expect(who('2025-10', '20000.00', { ptExempt: true }).figures.pt).toBe('0.00');
    expect(who('2025-10', '20000.00', { state: null }).unchecked).toEqual(['work state']);
    expect(who('2025-10', '20000.00', { state: '07' }).unchecked).toEqual(['professional tax of state 07', 'LWF of state 07']);
    expect(statutoryFor({ ...rates, pf: [{ ...pf('2014-09-01', '15000.00'), confirmed: false }] }, { month: '2025-10', end: '2025-10-28', state: '27', joinedOn: null, basic: '1.00',
      hra: '0.00', otherAllowances: '0.00', salary: [] }).unchecked).toEqual(['PF rates']);
  });
});
