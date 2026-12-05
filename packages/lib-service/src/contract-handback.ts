// Hand-back and the steps around it (ADR-011 §2, §5; W8 RAD-187), re-exported by contract.ts: repair done, back to repair,
// hand back unrepaired, cancel and reopen. Like the job card, no price: the bill and payment come in their own part.
// Like every contract file it imports only zod and lib-common (D5).
import { idString, reason, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** POST /jobs/:id/repair-done (jobs:work, at the person's scope): the job goes from `repair` to `ready`, repaired. */
export const markRepairDone = sessionContract('POST', '/jobs/:id/repair-done', 'jobs:work', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});

/** POST /jobs/:id/back-to-repair (jobs:work, at the person's scope): `ready` back to `repair`, with the reason (it failed the test at hand-back). */
export const sendBackToRepair = sessionContract('POST', '/jobs/:id/back-to-repair', 'jobs:work', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});

/** POST /jobs/:id/return (jobs:hand_back): a `ready` job that was not repaired is handed back as it came, `returned`, with nothing to pay. */
export const handBackUnrepaired = sessionContract('POST', '/jobs/:id/return', 'jobs:hand_back', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status', 'was_repaired'],
});

/** POST /jobs/:id/cancel (jobs:cancel): a job from `diagnosis` to `ready` closed without hand-back, with the reason. */
export const cancelJob = sessionContract('POST', '/jobs/:id/cancel', 'jobs:cancel', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status', 'parts_fitted'],
});

/** POST /jobs/:id/reopen (jobs:cancel): a `returned` or `cancelled` job back to `quote` (diagnosed) or `diagnosis`, with the reason. */
export const reopenJob = sessionContract('POST', '/jobs/:id/reopen', 'jobs:cancel', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});
