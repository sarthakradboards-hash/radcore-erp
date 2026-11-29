import { dateString } from '@radcore/lib-common';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { askedDates } from './asked-dates.ts';

const range = z.object({ from: dateString(), to: dateString() }).refine((r) => r.from <= r.to);
const fallback = { from: '2026-04-01', to: '2026-11-29' };
const ask = (query: string) => askedDates(range, new URLSearchParams(query), fallback);

it('takes the address only when it holds every date, in order', () => {
  expect(ask('from=2026-05-01&to=2026-05-31')).toEqual({ from: '2026-05-01', to: '2026-05-31' });
  expect(ask('from=2026-05-01')).toEqual(fallback);
  expect(ask('from=2026-02-30&to=2026-05-31')).toEqual(fallback);
  expect(ask('from=2026-06-01&to=2026-05-31')).toEqual(fallback);
});
