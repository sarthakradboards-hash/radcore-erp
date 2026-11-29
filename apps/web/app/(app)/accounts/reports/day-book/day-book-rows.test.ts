import { expect, it } from 'vitest';
import { dayRows, type DayEntry } from './day-book-rows.ts';

const entry = (entryId: string, ...accounts: string[]) => ({ entryId, lines: accounts.map((accountName) => ({ accountName })) }) as unknown as DayEntry;

it('makes a row per line in the server’s order, the entry named on its first, each with its own key', () => {
  const rows = dayRows([entry('a', 'Bank', 'Sales'), entry('b', 'Cash', 'Bank')]);
  expect(rows.map((r) => [r.entry.entryId, r.line.accountName, r.first]))
    .toEqual([['a', 'Bank', true], ['a', 'Sales', false], ['b', 'Cash', true], ['b', 'Bank', false]]);
  expect(new Set(rows.map((r) => r.key)).size).toBe(4);
});
