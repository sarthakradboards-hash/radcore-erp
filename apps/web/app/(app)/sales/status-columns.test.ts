// A closed order says when goods delivered are still to be billed (RAD-278 D-021).
import { expect, it } from 'vitest';
import { orderStatus } from './status-columns.tsx';
import type { OrderRow } from './shared.tsx';

const word = (status: OrderRow['status'], delivered: OrderRow['delivered'], invoiced: OrderRow['invoiced']) =>
  orderStatus.cell({ status, delivered, invoiced } as OrderRow);

it('names a closed order with a delivery unbilled, and no other', () => {
  expect(word('closed', 'all', 'none')).toBe('Closed: delivered, not invoiced yet');
  expect(word('closed', 'all', 'part')).toBe('Closed: delivered, not invoiced yet');
  expect(word('closed', 'part', 'none')).toBe('Closed: delivered, not invoiced yet');
  expect([word('closed', 'all', 'all'), word('closed', 'none', 'none'), word('closed', 'part', 'part')]).toEqual(['Closed', 'Closed', 'Closed']);
  expect(word('confirmed', 'all', 'none')).toBe('Confirmed');
});
