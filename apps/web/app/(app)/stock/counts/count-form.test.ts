// "Counted at" holds India time whatever the browser's zone (RC-204): read in the browser's own, a count's moment moves.
import { afterAll, expect, it } from 'vitest';
import { localMoment, newCount } from './count-form.tsx';

const zone = process.env['TZ'];
process.env['TZ'] = 'Asia/Tokyo';
afterAll(() => {
  if (zone === undefined) delete process.env['TZ'];
  else process.env['TZ'] = zone;
});

it('reads the box as India time and fills a new count with it', () => {
  expect(localMoment.parse('2026-03-05T05:22')).toBe('2026-03-04T23:52:00.000Z');
  expect(localMoment.safeParse('nonsense').success).toBe(false);
  const filled = new Date(`${newCount().countedAt}:00+05:30`).getTime();
  expect(Math.abs(Date.now() - filled)).toBeLessThan(120_000);
});
