// The day book as a table: a row per line, its entry's own cells on the first (RAD-169 on RAD-160's dayBook).
import type { dayBookContract } from '@radcore/lib-accounts/contract';
import type { z } from 'zod';

export type DayEntry = z.output<typeof dayBookContract.output>['items'][number];
export type DayRow = { key: string; entry: DayEntry; line: DayEntry['lines'][number]; first: boolean };

export const dayRows = (entries: readonly DayEntry[]): DayRow[] =>
  entries.flatMap((entry) => entry.lines.map((line, i) => ({ key: `${entry.entryId}-${i}`, entry, line, first: i === 0 })));
