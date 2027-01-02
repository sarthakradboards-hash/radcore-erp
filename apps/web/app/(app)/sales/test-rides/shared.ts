// The test ride screens' row type, read off lib-sales' contract (RAD-127), and the refusals in a ride's own words.
import { TEST_RIDE_OUTCOMES, type listTestRides } from '@radcore/lib-sales/contract';
import type { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';
import { SALES_MESSAGES } from '../shared.tsx';

export const OUTCOMES = TEST_RIDE_OUTCOMES;
export type RideRow = z.output<typeof listTestRides.output>['items'][number];

/** A ride's refusals: the shared words, with `wrong_status` said for a ride (an outcome is recorded once, and before its time
 * only "called off" is allowed) and `not_demo`. */
export const RIDE_MESSAGES: Partial<Record<string, string>> = {
  ...SALES_MESSAGES, not_demo: t('sales.err.not_demo'), wrong_status: t('sales.ride.err.wrong_status'),
};

/** What the outcome dialog says and offers: before its time a ride can only be called off. */
export function rideWords(scheduledAt: string, now = Date.now()) {
  const coming = Date.parse(scheduledAt) > now;
  return coming
    ? { coming, title: 'sales.ride.callOff.title', action: 'sales.ride.callOff', keep: 'sales.ride.callOff.keep', outcome: 'cancelled', options: ['cancelled'] as const } as const
    : { coming, title: 'sales.ride.record.title', action: 'sales.ride.record.save', keep: 'sales.cancel', outcome: '', options: OUTCOMES } as const;
}
