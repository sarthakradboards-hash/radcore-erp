// A unit's sale, warranty and service jobs (RAD-273), worked out as the desk does (ADR-011 §4). Imports only zod and
// lib-common (D5).
import { dateString, idString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';
import { jobRow } from './contract-jobs.ts';

const doc = z.object({ id: idString(), number: z.string() }).nullable();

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
  }),
});
