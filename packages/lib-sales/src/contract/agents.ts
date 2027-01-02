// Agents (D-055): the suppliers who earn commission on a sale, each on a percentage or a fixed amount.
import { dateString, dec, idString, momentString, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const basis = z.enum(['percent', 'fixed']);
const agent = z.object({ partyId: idString(), name: z.string(), basis, figure: moneyString(), active: z.boolean(),
  version: momentString() });

export const listAgents = sessionContract('GET', '/agents', 'agents:read', {
  input: z.object({}), output: z.object({ items: z.array(agent) }),
});

/** The agents a sale may name: the switched-on ones, by name only, never a rate or a contact. Under sales:read, which
 * everyone who makes a sale holds, whether or not they see the agents themselves. */
export const listAgentNames = sessionContract('GET', '/agents/names', 'sales:read', {
  input: z.object({}), output: z.object({ items: z.array(z.object({ id: idString(), name: z.string() })) }),
});

/** `version` is the terms the person saw, null for a new agent: refused (`version_changed`) when they differ, so an old
 * page undoes nobody's rate. Makes a supplier an agent, or changes their rate: `not_a_supplier` for any other party. */
export const saveAgent = sessionContract('PUT', '/agents/:partyId', 'agents:write', {
  input: z.object({ partyId: z.uuid({ error: 'Pick a supplier' }), basis, figure: moneyString(), active: z.boolean(), version: momentString().nullable() })
    // The guard: zod runs this after a figure that failed its own check.
    .refine((a) => !/^\d+(\.\d+)?$/.test(a.figure) || (dec(a.figure).gt(0) && (a.basis === 'fixed' || dec(a.figure).lte(100))),
      { path: ['figure'], message: 'Enter more than 0, and no more than 100 for a percentage' }),
  output: z.object({}), errors: ['not_a_supplier', 'version_changed'],
});

/** What each agent earned in a month (D-055): a row per invoice, and a negative one for what came back or was cancelled.
 * `due` is the part on invoices the customer has paid, as they stand now. */
export const listCommissions = sessionContract('GET', '/agents/commissions', 'agents:read', {
  input: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month') }),
  output: z.object({ items: z.array(z.object({ partyId: idString(), name: z.string(), total: moneyString({ signed: true }), due: moneyString({ signed: true }),
    rows: z.array(z.object({ date: dateString(), invoiceId: idString(), invoiceNumber: z.string(), creditNoteNumber: z.string().nullable(),
      value: moneyString({ signed: true }), basis: z.enum(['percent', 'fixed']), rate: moneyString(), amount: moneyString({ signed: true }),
      customerPaid: z.boolean().nullable() })) })) }),
});
