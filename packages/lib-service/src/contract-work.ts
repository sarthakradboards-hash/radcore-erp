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
    /** True when the job's model names its type: only a type chosen at intake (the model has none) may be changed. */
    typeFixed: z.boolean(),
    types: z.array(z.object({ id: idString(), name: z.string() })),
    /** The type's checks with their ticks (null: not yet), then ticked checks no longer on its list (`listed` false, read-only). */
    checklist: z.array(z.object({ text: z.string(), ok: z.boolean().nullable(), listed: z.boolean() })),
    parts: z.array(z.object({ itemId: idString(), sku: z.string(), name: z.string(), count: z.number().int() })),
    diagnosis: z.object({ note: z.string(), at: momentString(), by: principalOut }).nullable(),
    outcome: z.enum(['repaired', 'not_repaired']).nullable(),
    /** The job's held bill (RAD-231) and where its approval stands; null when none is held; `orderId` is null when the reader may not complete or drop it (invoices:write at its owner's scope). */
    bill: z.object({ orderId: idString().nullable(), state: z.enum(['waiting', 'approved', 'rejected']),
      /** How many card payments were planned (each needs its approval code when the bill is completed); 0 when `orderId` is null. No price on this read (ADR-011 §5). */
      cards: z.number().int() }).nullable(),
  }),
});

/**
 * PUT /jobs/:id/checks (jobs:work, at the person's scope; in `diagnosis`): ticks set on lines of the job's type's
 * checklist (lines not given stay as they were).
 */
export const putJobChecks = sessionContract('PUT', '/jobs/:id/checks', 'jobs:work', {
  input: z.object({
    id: idString(),
    checks: z.array(z.object({ text: z.string().trim().min(1).max(60), ok: z.boolean() })).max(40)
      .refine((a) => new Set(a.map((c) => c.text)).size === a.length, 'Each line once'),
  }),
  output: z.object({}),
  errors: ['wrong_status'],
});

/**
 * PUT /jobs/:id/type (jobs:assign; in `diagnosis`): the job's product type changed, with a reason in its history. Only
 * a type chosen at intake because the model has none (`type_fixed` otherwise); the job keeps its technician, and the
 * parts picked for the old type are dropped. The old type's ticks stay stored, for a change back.
 */
export const putJobType = sessionContract('PUT', '/jobs/:id/type', 'jobs:assign', {
  input: z.object({ id: idString(), productTypeId: idString(), reason: reason() }),
  output: z.object({}),
  errors: ['wrong_status', 'unknown_product_type', 'type_fixed'],
});

/** GET /jobs/:id/parts (jobs:work, at the person's scope): the active spare parts of the job's type, by name, each
 * with its picture and whether it fits the job's model (a part naming no model fits all). No rate. */
export const listJobParts = sessionContract('GET', '/jobs/:id/parts', 'jobs:work', {
  input: z.object({ id: idString() }),
  output: z.object({ parts: z.array(z.object({ itemId: idString(), sku: z.string(), name: z.string(), pictureUrl: z.string().nullable(),
    fits: z.boolean(),
    /** On hand at the parts store (`service.parts_place`); null where none is set. A quantity, never a price. */
    stock: z.string().nullable() })) }),
});

/** PUT /jobs/:id/parts (jobs:work, at the person's scope; in `diagnosis` or `quote`): the parts picked, rewritten whole, each an
 * active part of the job's type (`not_a_part`). */
export const putJobParts = sessionContract('PUT', '/jobs/:id/parts', 'jobs:work', {
  input: z.object({
    id: idString(),
    parts: z.array(z.object({ itemId: idString(), count: z.number().int().min(1).max(99) })).max(50)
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
