import { expect, it } from 'vitest';
import { costWords } from './about.tsx';

it('words the cost of a below-cost request, and nothing where the server gave none', () => {
  expect(costWords([{ code: 'below_cost', amount: '61250.00' }, { code: 'over_limit', amount: '5.00' }] as never))
    .toEqual([expect.stringContaining('61,250')]);
  expect(costWords([{ code: 'below_cost', amount: null }])).toEqual([]);
});
