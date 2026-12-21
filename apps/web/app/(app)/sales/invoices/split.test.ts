import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { paymentSplit, splitSchema } from './split.ts';

const others = [{ table: 'invoices', id: '2', label: 'INV-2', open: '500.00', date: '2026-11-10' }];
const parse = (amount: string, split: string[], businessDate = '2026-11-15') =>
  splitSchema(others, { date: '2026-11-12', due: '1000.00' }, { amount: z.string(), businessDate: z.string() }).safeParse({ amount, split, businessDate });

describe('splitting one receipt', () => {
  it('gives the first document what the others leave, capped at what it owes', () => {
    expect(paymentSplit('1500.50', ['500.00'], '1000.50')).toBe('1000.50');
    expect(paymentSplit('600', ['500.00'], '1000.50')).toBe('100.00');
    expect(paymentSplit('500', ['500.00'], '1000.50')).toBe('0.00');
    expect(paymentSplit('5000', [''], '1000.50')).toBe('1000.50');
    expect(paymentSplit('', ['500.00'], '1000.50')).toBe('0.00');
  });
  it('refuses a box over what is open, and boxes that add to more than the amount', () => {
    expect(parse('900.00', ['500.00']).success).toBe(true);
    expect(parse('900.00', ['500.01']).error?.issues[0]?.path).toEqual(['split', 0]);
    expect(parse('400.00', ['500.00']).error?.issues[0]?.path).toEqual(['amount']);
    expect(parse('x', ['500.00']).success).toBe(true);
  });
  it('refuses a date before a document it pays, while nothing is saved yet', () => {
    expect(parse('900.00', ['500.00'], '2026-11-11').error?.issues[0]?.path).toEqual(['businessDate']);
    expect(parse('900.00', ['500.00'], '2026-11-09').error?.issues[0]?.path).toEqual(['split', 0]);
    // All of it on the other, so this document's date doesn't matter.
    expect(parse('500.00', ['500.00'], '2026-11-11').success).toBe(true);
  });
});
