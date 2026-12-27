import { expect, it } from 'vitest';
import { latestPaid } from './payroll-months.ts';

const m = (month: string, kind = 'regular', total: string | null = '1.00') => ({ month, kind, total });

it('takes the last six months of an oldest-first list, still oldest first', () => {
  const items = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'].map((x) => m(x));
  expect(latestPaid(items).map((x) => x.month)).toEqual(['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08']);
});

it('skips final settlements and months without a total', () => {
  expect(latestPaid([m('2026-01'), m('2026-02', 'final'), m('2026-03', 'regular', null)]).map((x) => x.month)).toEqual(['2026-01']);
});
