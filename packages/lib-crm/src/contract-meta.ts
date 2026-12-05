// Meta's connection check and catch-up (RAD-200, ADR-013 §6, §7), re-exported by contract.ts. Both queue a job: the call to
// Meta is made by the worker, never inside a request's transaction; the result is on the integrations screen.
import { sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** POST /integrations/meta/check (integrations:manage): asks Meta whether the page token works and when it ends. */
export const checkMetaConnection = sessionContract('POST', '/integrations/meta/check', 'integrations:manage', {
  input: z.object({}), output: z.object({}),
});

/** POST /integrations/meta/catch-up (integrations:manage): fetches a lead form's leads since the last one received,
 * skipping any already in. `formId` is Meta's, digits only. */
export const catchUpMetaLeads = sessionContract('POST', '/integrations/meta/catch-up', 'integrations:manage', {
  input: z.object({ formId: z.string().regex(/^[0-9]{1,30}$/, 'Enter the form’s number, digits only') }), output: z.object({}),
});
