// Agents (D-055): the suppliers who earn commission on a sale, each on a percentage or a fixed amount.
import { dec, idString, momentString, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const basis = z.enum(['percent', 'fixed']);
const agent = z.object({ partyId: idString(), name: z.string(), basis, figure: moneyString(), active: z.boolean(),
  version: momentString() });

export const listAgents = sessionContract('GET', '/agents', 'agents:read', {
  input: z.object({}), output: z.object({ items: z.array(agent) }),
});

/** `version` is the terms the person saw, null for a new agent: refused (`version_changed`) when they differ, so an old
 * page undoes nobody's rate. Makes a supplier an agent, or changes their rate: `not_a_supplier` for any other party. */
export const saveAgent = sessionContract('PUT', '/agents/:partyId', 'agents:write', {
  input: z.object({ partyId: idString(), basis, figure: moneyString(), active: z.boolean(), version: momentString().nullable() })
    // The guard: zod runs this after a figure that failed its own check.
    .refine((a) => !/^\d+(\.\d+)?$/.test(a.figure) || (dec(a.figure).gt(0) && (a.basis === 'fixed' || dec(a.figure).lte(100))),
      { path: ['figure'], message: 'Enter more than 0, and no more than 100 for a percentage' }),
  output: z.object({}), errors: ['not_a_supplier', 'version_changed'],
});
