import { expect, it } from 'vitest';
import { summed } from './list-total.tsx';

it('adds up posted invoices only', () => {
  expect(['draft', 'posted', 'cancelled'].map((status) => summed({ status, total: '100.00' } as never))).toEqual([null, '100.00', null]);
});
