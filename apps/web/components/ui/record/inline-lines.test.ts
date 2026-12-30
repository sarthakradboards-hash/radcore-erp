import { describe, expect, it } from 'vitest';
import { dec, sum } from '@radcore/lib-common';
import { lineAmount, untaxed } from './inline-lines.tsx';

describe('the total under inline lines', () => {
  it('adds quantity × rate less discount in decimals, and leaves out a line not all typed', () => {
    expect(untaxed([{ qty: '3', rate: '0.1' }, { qty: '1', rate: '0.2', discountPercent: '0' }])).toBe('0.50');
    expect(untaxed([{ qty: '2', rate: '100', discountPercent: '12.5' }, { qty: '', rate: '9' }, { qty: '1', rate: 'x' }])).toBe('175.00');
    expect(untaxed([])).toBe('0.00');
  });
  it('shows line amounts that add up to the total, and none for a line not all typed', () => {
    const lines = [{ qty: '3', rate: '33.335', discountPercent: '10' }, { qty: '1', rate: '0.005' }, { qty: '', rate: '9' }];
    expect(lines.map((l) => lineAmount(l))).toEqual(['90.00', '0.01', null]);
    // Each line rounds before the total, as the server's: two of 0.005 are 0.02, where adding first would give 0.01.
    expect(untaxed([{ qty: '1', rate: '0.005' }, { qty: '1', rate: '0.005' }])).toBe('0.02');
    expect(sum(lines.flatMap((l) => lineAmount(l) ?? [])).eq(dec(untaxed(lines)))).toBe(true);
  });
});
