// A unit's sale, warranty and service jobs (RAD-273), worked out as the desk does (ADR-011 §4). Imports only zod and
// lib-common (D5).
import { dateString, idString, pii, piiRecord, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';
import { jobRow } from './contract-jobs.ts';

const doc = z.object({ id: idString(), number: z.string() }).nullable();
// Who rode a franchise's vehicle away (D-054), whole to units:register.
const rider = piiRecord('unit_riders', z.object({ id: idString(), name: pii(), phone: pii(z.string(), 'last4'), boughtOn: dateString() }),
  { seenWith: 'units:register' });

/** GET /service/units/:id (stock:read). `sale` is null while it isn't with a customer. Its buyer and documents show only to
 * someone who may read that sale (`hidden` when none of them), its jobs only within jobs:read (null without it). */
export const getServiceUnit = sessionContract('GET', '/service/units/:id', 'stock:read', {
  input: z.object({ id: idString() }),
  output: z.object({
    sale: z.object({
      // The invoice's date; null while delivered and not invoiced.
      soldOn: dateString().nullable(), hidden: z.boolean(),
      customer: z.object({ id: idString(), name: z.string() }).nullable(), invoice: doc, delivery: doc,
    }).nullable(),
    warranty: z.object({
      status: z.enum(['warranty', 'out_of_warranty', 'none']),
      // The last day covered.
      until: dateString().nullable(), why: z.enum(['not_sold', 'not_invoiced', 'no_months']).nullable(),
    }),
    jobs: z.array(jobRow).nullable(),
    // Sold to a franchise and billed, so a rider can be recorded.
    franchise: z.boolean(),
    rider: rider.nullable(),
  }),
});

/** POST /service/units/:id/rider (units:register; D-054): who rode a franchise's vehicle away, and when; saved again, it
 * corrects the same record. not_franchise_sale: it isn't out on an invoice to a franchise. rider_date: before that
 * invoice, or after today. */
export const registerRider = sessionContract('POST', '/service/units/:id/rider', 'units:register', {
  input: z.object({ id: idString(), name: z.string().trim().min(1, 'Enter the rider’s name').max(200),
    phone: z.string().regex(/^[6-9][0-9]{9}$/, 'Enter the 10-digit mobile number'), boughtOn: dateString() }),
  output: z.object({}), errors: ['not_franchise_sale', 'rider_date'],
});
