// Diagnosis (ADR-011 §2, §5, §6; W4 RAD-183), re-exported by contract.ts: the checklist, the parts picked and the
// diagnosis, all while the job is in `diagnosis`. Like the job card, no price: a technician reads and writes these.
// Like every contract file it imports only zod and lib-common (D5).
import { idString, momentString, principalOut, reason, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/**
 * GET /jobs/:id/work (jobs:read, at the person's scope): the job's product type and the active types it may change to,
 * its type's checklist with what was ticked (null: not yet), the parts picked, and the diagnosis once submitted.
 */
export const getJobWork = sessionContract('GET', '/jobs/:id/work', 'jobs:read', {
  input: z.object({ id: idString() }),
  output: z.object({
    productTypeId: idString().nullable(),
    types: z.array(z.object({ id: idString(), name: z.string() })),
    checklist: z.array(z.object({ position: z.number().int(), text: z.string(), ok: z.boolean().nullable() })),
    parts: z.array(z.object({ itemId: idString(), sku: z.string(), name: z.string(), quantity: z.number().int() })),
    diagnosis: z.object({ note: z.string(), at: momentString(), by: principalOut }).nullable(),
    outcome: z.enum(['repaired', 'not_repaired']).nullable(),
  }),
});

/**
 * PUT /jobs/:id/checks (jobs:work, at the person's scope; in `diagnosis`): ticks set on a product type's checklist
 * (lines not given stay as they were). A type other than the job's changes the job's type (the parts picked for the
 * old one are dropped), and the old type's ticks are kept for a change back.
 */
export const putJobChecks = sessionContract('PUT', '/jobs/:id/checks', 'jobs:work', {
  input: z.object({
    id: idString(), productTypeId: idString(),
    checks: z.array(z.object({ position: z.number().int().min(1).max(40), ok: z.boolean() })).max(40)
      .refine((a) => new Set(a.map((c) => c.position)).size === a.length, 'Each line once'),
  }),
  output: z.object({}),
  errors: ['wrong_status', 'unknown_product_type'],
});

/** GET /jobs/:id/parts (jobs:work, at the person's scope): the active spare parts of the job's type, by name, each
 * with its picture and whether it fits the job's model (a part naming no model fits all). No rate. */
export const listJobParts = sessionContract('GET', '/jobs/:id/parts', 'jobs:work', {
  input: z.object({ id: idString() }),
  output: z.object({ parts: z.array(z.object({ itemId: idString(), sku: z.string(), name: z.string(), pictureUrl: z.string().nullable(),
    fits: z.boolean() })) }),
});

/** PUT /jobs/:id/parts (jobs:work, at the person's scope; in `diagnosis`): the parts picked, rewritten whole, each an
 * active part of the job's type (`not_a_part`). */
export const putJobParts = sessionContract('PUT', '/jobs/:id/parts', 'jobs:work', {
  input: z.object({
    id: idString(),
    parts: z.array(z.object({ itemId: idString(), quantity: z.number().int().min(1).max(99) })).max(50)
      .refine((a) => new Set(a.map((p) => p.itemId)).size === a.length, 'Each part once'),
  }),
  output: z.object({}),
  errors: ['wrong_status', 'not_a_part'],
});

/** POST /jobs/:id/diagnosis (jobs:work, at the person's scope): the diagnosis submitted, stamped now; the job moves to
 * `quote` for the service head to price. */
export const submitDiagnosis = sessionContract('POST', '/jobs/:id/diagnosis', 'jobs:work', {
  input: z.object({ id: idString(), note: z.string().trim().min(1, 'Write the diagnosis').max(2000) }),
  output: z.object({}),
  errors: ['wrong_status'],
});

/** POST /jobs/:id/cant-fix (jobs:work, at the person's scope): the job goes to `ready`, not repaired, with the reason;
 * there is nothing to pay. */
export const markCantFix = sessionContract('POST', '/jobs/:id/cant-fix', 'jobs:work', {
  input: z.object({ id: idString(), reason: reason() }),
  output: z.object({}),
  errors: ['wrong_status'],
});
