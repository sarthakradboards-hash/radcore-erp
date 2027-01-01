import { describe, expect, it } from 'vitest';
import { keptLines, type Named } from './kept-lines.ts';

const line = (itemId: string, qty = '1', rate = '100') => ({ itemId, qty, rate, discountPercent: '0' });
const old = [{ id: 'a', lineNo: 1, ...line('bike', '1.000') }, { id: 'b', lineNo: 2, ...line('helmet') }, { id: 'c', lineNo: 3, ...line('bike') }];
const none = new Map<string, Named>();

describe('keptLines', () => {
  it('keeps the id of a line that stays or changes, wherever it moves, and gives a new line none', () => {
    expect(keptLines(old, [line('lock'), line('helmet', '2'), line('bike'), line('bike')], none)).toEqual({ ids: [undefined, 'b', 'a', 'c'] });
  });

  it('keeps a booked line as it is beside one like it that changes', () => {
    expect(keptLines(old, [line('bike', '2'), line('bike'), line('helmet')], new Map([['c', 'live']]))).toEqual({ ids: ['a', 'c', 'b'] });
  });

  it('refuses to change or drop a booked line', () => {
    expect(keptLines(old, [line('bike', '1', '90'), line('helmet')], new Map([['a', 'live']]))).toEqual({ refused: { lineNo: 1, why: 'live' } });
  });

  it('lets a line with only a cancelled booking or delivery change, but not leave the order', () => {
    const past = new Map<string, Named>([['b', 'past']]);
    expect(keptLines(old, [line('helmet', '3')], past)).toEqual({ ids: ['b'] });
    expect(keptLines(old, [line('bike')], past)).toEqual({ refused: { lineNo: 2, why: 'past' } });
  });
});
