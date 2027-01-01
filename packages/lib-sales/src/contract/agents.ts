// Agents (D-055): the suppliers who earn commission on a sale, each on a percentage or a fixed amount.
import { dec, idString, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const basis = z.enum(['percent', 'fixed']);
const agent = z.object({ partyId: idString(), name: z.string(), basis, figure: moneyString(), active: z.boolean() });

export const listAgents = sessionContract('GET', '/agents', 'agents:read', {
  input: z.object({}), output: z.object({ items: z.array(agent) }),
});

/** Makes a supplier an agent, or changes their rate: `not_a_supplier` for any other party. */
export const saveAgent = sessionContract('PUT', '/agents/:partyId', 'agents:write', {
  input: z.object({ partyId: idString(), basis, figure: moneyString(), active: z.boolean() })
    // The guard: zod runs this after a figure that failed its own check.
    .refine((a) => !/^\d+(\.\d+)?$/.test(a.figure) || (dec(a.figure).gt(0) && (a.basis === 'fixed' || dec(a.figure).lte(100))),
      { path: ['figure'], message: 'Enter more than 0, and no more than 100 for a percentage' }),
  output: z.object({}), errors: ['not_a_supplier'],
});
