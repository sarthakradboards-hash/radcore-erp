// "Counted at" holds India time whatever the browser's zone (RC-204): read in the browser's own, a count's moment moves.
import { afterAll, expect, it, vi } from 'vitest';
import { localMoment, newCount } from './count-form.tsx';

const zone = process.env['TZ'];
process.env['TZ'] = 'Asia/Tokyo';
afterAll(() => {
  vi.useRealTimers();
  if (zone === undefined) delete process.env['TZ'];
  else process.env['TZ'] = zone;
});

it('reads the box as India time and fills a new count with it', () => {
  expect(localMoment.parse('2026-03-05T05:22')).toBe('2026-03-04T23:52:00.000Z');
  expect(localMoment.safeParse('nonsense').success).toBe(false);
  vi.useFakeTimers({ now: new Date('2026-03-04T23:52:00Z'), toFake: ['Date'] });
  expect(newCount().countedAt).toBe('2026-03-05T05:22');
});
