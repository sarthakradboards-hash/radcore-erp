import { describe, expect, it } from 'vitest';
import { sectionsLeftOut } from '../text-rows.tsx';
import { carryTexts } from './invoice-texts.ts';

const pick = (id: string, orderLineNo: number) => ({ deliveryLineId: id, qty: '1', orderLineNo });

describe('an order’s sections and notes on its invoice', () => {
  it('puts each before the first billed line that follows it', () => {
    // Lines 1 to 4 on the order; only 2 and 4 are billed. S before 1, N after 2, E after 4.
    const out = carryTexts([pick('d4', 4), pick('d2', 2)], [{ afterLine: 0, kind: 'section', text: 'S' }, { afterLine: 2, kind: 'note', text: 'N' },
      { afterLine: 4, kind: 'note', text: 'E' }]);
    expect(out.lines.map((l) => l.deliveryLineId)).toEqual(['d2', 'd4']);
    expect(out.texts.map((x) => [x.text, x.afterLine])).toEqual([['S', 0], ['N', 1], ['E', 2]]);
  });
  it('leaves out a section with no billed line under it, and its notes, and brings it along when its lines are billed', () => {
    // Order: S1, L1, L2, N1, S2, L3, L4, N2. Notes before any section stay.
    const texts = [{ afterLine: 0, kind: 'note' as const, text: 'top' }, { afterLine: 0, kind: 'section' as const, text: 'S1' }, { afterLine: 2, kind: 'note' as const, text: 'N1' },
      { afterLine: 2, kind: 'section' as const, text: 'S2' }, { afterLine: 4, kind: 'note' as const, text: 'N2' }];
    const names = (picked: ReturnType<typeof pick>[]) => carryTexts(picked, texts).texts.map((x) => [x.text, x.afterLine]);
    expect(names([pick('a', 1), pick('b', 2)])).toEqual([['top', 0], ['S1', 0], ['N1', 2]]);
    expect(sectionsLeftOut(texts, carryTexts([pick('a', 1), pick('b', 2)], texts).texts)).toBe(1);
    expect(names([pick('c', 3), pick('d', 4)])).toEqual([['top', 0], ['S2', 0], ['N2', 2]]);
  });
  it('leaves the lines as delivered when there are no texts', () => {
    expect(carryTexts([pick('b', 2), pick('a', 1)], []).lines.map((l) => l.deliveryLineId)).toEqual(['b', 'a']);
  });
});
