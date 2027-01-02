import { expect, it } from 'vitest';
import { t } from '../../../../lib/i18n/index.ts';
import { rideWords } from './shared.ts';

const now = Date.parse('2026-11-20T10:00:00Z');

it('asks to call off a ride still to come, on buttons that say which is which', () => {
  const r = rideWords('2026-11-21T10:00:00Z', now);
  expect([t(r.action), t(r.keep), r.outcome, [...r.options]]).toEqual(['Call off', 'Keep the ride', 'cancelled', ['cancelled']]);
  expect(rideWords('2026-11-19T10:00:00Z', now).options).toContain('liked');
});
