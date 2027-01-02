import { expect, it } from 'vitest';
import { writtenOff } from './written-off.ts';

it('lists only what the books hold and the count has at 0', () => {
  const line = (found: string, book: string) => ({ found, book });
  expect(writtenOff([line('0.000', '3.000'), line('2.000', '3.000'), line('0.000', '0.000'), line('0.000', '-1.000')])).toEqual([line('0.000', '3.000')]);
});
