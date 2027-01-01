// Two records of one customer merged (RAD-278 D-073), re-exported by ./contract. Like every contract file it imports
// only zod and lib-common (D5).
import { idString, reason, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** PUT /parties/:id/merge (parties:manage), with the person's reason (D-073): two records of one customer. `into` is the
 * record kept; this one is switched off and points at it. null undoes the merge and switches this one back on.
 * merge_refused says why, in its message. */
export const setPartyMerge = sessionContract('PUT', '/parties/:id/merge', 'parties:manage', {
  input: z.object({ id: idString(), into: idString().nullable(), reason: reason() }),
  output: z.object({}), errors: ['system_party', 'merge_refused'],
});

const named = z.object({ id: idString(), name: z.string() });
/** GET /parties/:id/merged (parties:read): the record this one is merged into, and the records merged into it. */
export const getPartyMerges = sessionContract('GET', '/parties/:id/merged', 'parties:read', {
  input: z.object({ id: idString() }), output: z.object({ into: named.nullable(), from: z.array(named) }),
});
