import { addDays, indiaDate } from '@radcore/lib-common';
import { expect, it } from 'vitest';
import { askedOn } from './ageing-values.ts';

it('takes today or a later day, and refuses an earlier one on the date box', () => {
  const today = indiaDate(new Date());
  expect(askedOn.safeParse({ on: today }).success).toBe(true);
  expect(askedOn.safeParse({ on: addDays(today, 30) }).success).toBe(true);
  expect(askedOn.safeParse({ on: addDays(today, -1) }).error?.issues.map((i) => i.path.join('.'))).toEqual(['on']);
});
