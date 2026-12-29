import { expect, it } from 'vitest';
import { amountText, TYPES, typeText } from './document-values.ts';

it('words every type, and says a hidden amount is hidden', () => {
  expect(TYPES.map(typeText)).toEqual(['Invoice', 'Purchase bill', 'Advance received', 'Advance paid']);
  expect([amountText('1250.5'), amountText(null)]).toEqual(['₹1,250.50', 'Hidden']);
});
