import { describe, expect, it } from 'vitest';
import { isDue, nextDue } from './schedule.ts';

describe('isDue', () => {
  it('daily: every day from the start, none before', () => {
    const r = { every: 'daily', onDay: null, startsOn: '2026-12-05' } as const;
    expect(isDue(r, '2026-12-04')).toBe(false);
    expect(isDue(r, '2026-12-05')).toBe(true);
    expect(isDue(r, '2027-01-01')).toBe(true);
  });

  it('weekly: only on its ISO weekday (7 is Sunday)', () => {
    const sun = { every: 'weekly', onDay: 7, startsOn: '2026-01-01' } as const;
    expect(isDue(sun, '2026-12-06')).toBe(true); // a Sunday
    expect(isDue(sun, '2026-12-07')).toBe(false);
    expect(isDue({ ...sun, onDay: 1 }, '2026-12-07')).toBe(true); // a Monday
  });

  it('monthly: its day, clamped to the last day of a short month', () => {
    const r = { every: 'monthly', onDay: 31, startsOn: '2026-01-01' } as const;
    expect(isDue(r, '2026-04-30')).toBe(true);
    expect(isDue(r, '2026-04-29')).toBe(false);
    expect(isDue(r, '2026-02-28')).toBe(true);
    expect(isDue(r, '2028-02-28')).toBe(false); // leap year: the 29th
    expect(isDue(r, '2028-02-29')).toBe(true);
    expect(isDue(r, '2026-05-31')).toBe(true);
    expect(isDue({ ...r, onDay: 15 }, '2026-05-15')).toBe(true);
    expect(isDue({ ...r, onDay: 15 }, '2026-05-31')).toBe(false);
  });
});

describe('nextDue', () => {
  it('counts days and weeks from the day done', () => {
    expect(nextDue('2026-12-28', 10, 'days')).toBe('2027-01-07');
    expect(nextDue('2026-12-28', 2, 'weeks')).toBe('2027-01-11');
  });

  it('counts months, a short month taking its last day', () => {
    expect(nextDue('2026-01-15', 1, 'months')).toBe('2026-02-15');
    expect(nextDue('2026-01-31', 1, 'months')).toBe('2026-02-28');
    expect(nextDue('2028-01-31', 1, 'months')).toBe('2028-02-29');
    expect(nextDue('2026-11-30', 3, 'months')).toBe('2027-02-28');
    expect(nextDue('2026-12-10', 12, 'months')).toBe('2027-12-10');
  });
});
