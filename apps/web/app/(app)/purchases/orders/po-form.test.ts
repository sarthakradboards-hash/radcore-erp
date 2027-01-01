// A purchase order isn't saved while its supplier, and so its currency, is still unknown (D-001).
import { expect, it } from 'vitest';
import { stillReading } from './po-form.tsx';

it('holds the save until the picked supplier is read', () => {
  expect([stillReading('b', undefined), stillReading('b', { id: 'a' })].every((why) => why?.includes('aren’t read yet'))).toBe(true);
  expect([stillReading('b', { id: 'b' }), stillReading('', undefined)]).toEqual([undefined, undefined]);
});
