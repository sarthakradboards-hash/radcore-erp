// Technicians, the round robin and the new-job alarm (ADR-011 §5, §9, §11; W3, RAD-182), re-exported by contract.ts.
// A technician's answers hold no price, payment or contact: a job here is its number, model and product type.
// Like every contract file it imports only zod and lib-common (D5).
import { idString, reason, reasonFields, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';
import { JOB_STATUSES } from './contract-jobs.ts';

const named = z.object({ id: idString(), name: z.string() });

/**
 * GET /service/technicians (jobs:assign): the technicians with their product types and open jobs, the people who may be
 * set up as one (their role works jobs), the active product types, and the received open jobs, each with its technician.
 */
export const getTechnicians = sessionContract('GET', '/service/technicians', 'jobs:assign', {
  input: z.object({}),
  output: z.object({
    technicians: z.array(z.object({ userId: idString(), name: z.string(), active: z.boolean(), productTypeIds: z.array(idString()),
      openJobs: z.number().int() })),
    people: z.array(named), types: z.array(named),
    jobs: z.array(z.object({ id: idString(), number: z.string(), status: z.enum(JOB_STATUSES), model: z.string(), productTypeId: idString(),
      technicianId: idString().nullable() })),
  }),
});

/** PUT /service/technicians/:userId (jobs:assign): a person set up as a technician, or changed; their types rewritten whole. */
export const putTechnician = sessionContract('PUT', '/service/technicians/:userId', 'jobs:assign', {
  input: z.object({ userId: idString(), active: z.boolean(), productTypeIds: z.array(idString()).max(50) }),
  output: z.object({}), errors: ['cannot_work_jobs', 'unknown_product_type'],
  dbErrors: { '23503:technician_skills_product_type_id_product_types_id_fk': { code: 'unknown_product_type', message: 'There is no such product type' } },
});

/** DELETE /service/technicians/:userId (jobs:assign): only once their open jobs are reassigned (`has_open_jobs`). */
export const removeTechnician = sessionContract('DELETE', '/service/technicians/:userId', 'jobs:assign', {
  input: z.object({ userId: idString() }), output: z.object({}), errors: ['has_open_jobs'],
});

/**
 * POST /jobs/:id/technician (jobs:assign): a received open job given to a person whose role works jobs, in its history.
 * Moving it from another technician needs a reason (`reason_needed`); a first assignment doesn't. One the rules wouldn't
 * give it to (switched off, or not set up for its type) is flagged.
 */
export const reassignJob = sessionContract('POST', '/jobs/:id/technician', 'jobs:assign', {
  // Marked again: the mark does not show through `.optional()`, and the change log keeps a given reason.
  input: z.object({ id: idString(), userId: idString(), reason: reason().optional().register(reasonFields, { keep: 'change_reason' }) }),
  output: z.object({ outsideRules: z.boolean() }), errors: ['cannot_work_jobs', 'wrong_status', 'same_technician', 'reason_needed'],
});

/** GET /jobs/alarm (jobs:work): the person's own new jobs not yet acknowledged; the alarm rings while there are any. */
export const getJobAlarm = sessionContract('GET', '/jobs/alarm', 'jobs:work', {
  input: z.object({}),
  output: z.object({ jobs: z.array(z.object({ id: idString(), number: z.string(), model: z.string() })) }),
});

/** POST /jobs/:id/seen (jobs:work, their own): "Got it", which stops the alarm for this job and is kept in its audit trail. */
export const ackJobAlarm = sessionContract('POST', '/jobs/:id/seen', 'jobs:work', {
  input: z.object({ id: idString() }), output: z.object({}),
});
