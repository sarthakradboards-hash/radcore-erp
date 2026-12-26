// When a routine makes its task (RAD-192): pure date maths on YYYY-MM-DD strings, no clock read.
import { addDays, period } from '@radcore/lib-common';

export type Every = 'daily' | 'weekly' | 'monthly';
export type Schedule = { every: Every; onDay: number | null; startsOn: string };

/** ISO weekday of a date: 1 Monday … 7 Sunday. */
const weekday = (date: string): number =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))).getUTCDay() || 7;

/** Whether the routine's task falls on `date`. A monthly day past the month's end (31 in April) falls on its last day. */
export function isDue({ every, onDay, startsOn }: Schedule, date: string): boolean {
  if (date < startsOn) return false;
  if (every === 'daily') return true;
  if (every === 'weekly') return weekday(date) === onDay;
  const last = Number(period(date).end.slice(8));
  return Number(date.slice(8)) === Math.min(onDay ?? 1, last);
}

/** The day a maintenance visit falls after the last was done (RAD-210): `every` days, weeks or months on. A month's day past the
 * target month's end falls on its last day (31 Jan + 1 month = 28 Feb). */
export function nextDue(from: string, every: number, unit: 'days' | 'weeks' | 'months'): string {
  if (unit !== 'months') return addDays(from, unit === 'weeks' ? every * 7 : every);
  const n = Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7)) - 1 + every;
  const month = `${String(Math.floor(n / 12)).padStart(4, '0')}-${String((n % 12) + 1).padStart(2, '0')}`;
  return `${month}-${String(Math.min(Number(from.slice(8)), Number(period(`${month}-01`).end.slice(8)))).padStart(2, '0')}`;
}
