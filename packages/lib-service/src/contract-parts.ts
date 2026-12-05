// Parts on order and fitted (ADR-011 §2, §6; W6 RAD-185), re-exported by contract.ts: a part ordered with the date it is
// expected, received back to repair, and fitted from stock. No price: a technician reads and writes these.
// Like every contract file it imports only zod and lib-common (D5).
import { dateString, idString, quantityString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const order = z.object({
  id: idString(), itemId: idString(), sku: z.string(), name: z.string(), count: z.number().int(),
  expectedOn: dateString().nullable(), status: z.enum(['on_order', 'received', 'cancelled']),
  /** On order and past its expected date. */
  late: z.boolean(),
});

/** GET /jobs/:id/supply (jobs:read, at the person's scope): the part orders newest first, and the parts on the approved
 * estimate with whether each is fitted yet. */
export const getJobSupply = sessionContract('GET', '/jobs/:id/supply', 'jobs:read', {
  input: z.object({ id: idString() }),
  output: z.object({
    orders: z.array(order),
    fit: z.array(z.object({ itemId: idString(), sku: z.string(), name: z.string(), count: z.number().int(), fitted: z.boolean() })),
  }),
});

/** POST /jobs/:id/orders (jobs:work, at the person's scope; from diagnosis to repair): a catalog part marked "needs ordering",
 * with the date it is expected. A job in repair waits in `parts`; an approval goes to `parts` while any order is open. */
export const orderJobPart = sessionContract('POST', '/jobs/:id/orders', 'jobs:work', {
  input: z.object({ id: idString(), itemId: idString(), count: z.number().int().min(1).max(99), expectedOn: dateString().nullable() }),
  output: z.object({ id: idString() }),
  errors: ['wrong_status', 'not_a_part', 'already_ordered'],
});

const orderRef = z.object({ id: idString(), orderId: idString() });
/** POST /jobs/:id/orders/:orderId/receive (jobs:work): the part has arrived; with no order left open, a job in `parts` goes back to repair. */
export const receiveJobPart = sessionContract('POST', '/jobs/:id/orders/:orderId/receive', 'jobs:work', {
  input: orderRef, output: z.object({}), errors: ['wrong_status'],
});

/** POST /jobs/:id/orders/:orderId/cancel (jobs:work): an order given up; the job resumes as for a receipt. */
export const cancelJobPartOrder = sessionContract('POST', '/jobs/:id/orders/:orderId/cancel', 'jobs:work', {
  input: orderRef, output: z.object({}), errors: ['wrong_status'],
});

/** POST /jobs/:id/resume (jobs:work): a job in `parts` back to repair by hand, whatever is still on order. */
export const resumeJobRepair = sessionContract('POST', '/jobs/:id/resume', 'jobs:work', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});

/**
 * POST /jobs/:id/fit (jobs:work, at the person's scope; in repair or parts): a part of the approved estimate issued from the
 * parts store to the service bay, all its quantity, through the stock engine. Batches and serials only where the item keeps them.
 * A fitted part can't be deleted (RC-064).
 */
export const fitJobPart = sessionContract('POST', '/jobs/:id/fit', 'jobs:work', {
  input: z.object({
    id: idString(), itemId: idString(),
    batches: z.array(z.object({ batchId: idString().nullable(), qty: quantityString() })).max(50),
    serials: z.array(z.string().trim().min(1).max(60)).max(99),
  }),
  output: z.object({ number: z.string() }),
  errors: ['wrong_status', 'not_approved', 'already_fitted', 'places_not_set', 'use_job', 'unknown_location', 'location_inactive', 'unknown_item',
    'quantity_too_precise', 'qty_not_positive', 'year_not_open', 'period_locked', 'month_filed', 'account_inactive', 'not_enough_stock',
    'batches_mismatch', 'units_mismatch', 'serial_twice', 'not_serialised', 'unit_held', 'no_estimate', 'transfer_same_location', 'needs_qc',
    'use_job_work', 'date_in_future'],
});

/** GET /jobs/blocked-on-parts (jobs:read, at the person's scope): jobs waiting in `parts`, each with its open orders; late ones flagged. */
export const listBlockedOnParts = sessionContract('GET', '/jobs/blocked-on-parts', 'jobs:read', {
  input: z.object({}),
  output: z.object({ jobs: z.array(z.object({
    id: idString(), number: z.string().nullable(), customer: z.string().nullable(), model: z.string(), late: z.boolean(),
    orders: z.array(order),
  })) }),
});
