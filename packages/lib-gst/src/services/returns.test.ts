import { expect, it } from 'vitest';
import { AMENDMENT_LAST_DAY } from './returns.ts';

it('refuses a last day to amend that not every year has', () => {
  const takes = (v: string) => AMENDMENT_LAST_DAY.schema.safeParse(v).success;
  expect(['11-30', '12-31', '01-31', '02-28'].map(takes)).toEqual([true, true, true, true]);
  expect(['02-29', '02-30', '04-31', '13-01', '11-00'].map(takes)).toEqual([false, false, false, false, false]);
});
