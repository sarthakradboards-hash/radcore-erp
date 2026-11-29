import { expect, it } from 'vitest';
import { ADD_MESSAGES, adjustmentSchema, errorsOf, newAdjustment, REMOVE_MESSAGES } from './adjustment-values.ts';

it('words exactly the refusals adding and removing can answer with', () => {
  expect(Object.keys(ADD_MESSAGES).toSorted()).toEqual([...(errorsOf.add ?? [])].toSorted());
  expect(Object.keys(REMOVE_MESSAGES).toSorted()).toEqual([...(errorsOf.remove ?? [])].toSorted());
});

const typed = { ...newAdjustment(), cgst: '90.50', reason: 'Unpaid for 180 days' };

it('takes a blank head as 0', () => {
  expect(adjustmentSchema.parse(typed)).toEqual({ ...typed, igst: '0', sgst: '0', cess: '0' });
});

it('needs an amount under a head and a reason, and answers a word typed as an amount without throwing', () => {
  expect(adjustmentSchema.safeParse({ ...typed, cgst: '0.00' }).error?.issues[0]?.path).toEqual(['igst']);
  expect(adjustmentSchema.safeParse({ ...typed, reason: ' ' }).success).toBe(false);
  expect(adjustmentSchema.safeParse({ ...typed, cgst: 'ten' }).success).toBe(false);
});
