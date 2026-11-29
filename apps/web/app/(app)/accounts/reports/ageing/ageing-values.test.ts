import { expect, it } from 'vitest';
import { askedOn } from './ageing-values.ts';

it('takes today or a later day, and refuses an earlier one on the date box', () => {
  const asked = askedOn('2026-03-01');
  expect(asked.safeParse({ on: '2026-03-01' }).success).toBe(true);
  expect(asked.safeParse({ on: '2026-03-31' }).success).toBe(true);
  expect(asked.safeParse({ on: '2026-02-28' }).error?.issues.map((i) => i.path.join('.'))).toEqual(['on']);
});
