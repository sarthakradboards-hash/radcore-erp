import { describe, expect, it } from 'vitest';
import { untaxed } from './inline-lines.tsx';

describe('the total under inline lines', () => {
  it('adds quantity × rate less discount in decimals, and leaves out a line not all typed', () => {
    expect(untaxed([{ qty: '3', rate: '0.1' }, { qty: '1', rate: '0.2', discountPercent: '0' }])).toBe('0.50');
    expect(untaxed([{ qty: '2', rate: '100', discountPercent: '12.5' }, { qty: '', rate: '9' }, { qty: '1', rate: 'x' }])).toBe('175.00');
    expect(untaxed([])).toBe('0.00');
  });
});
