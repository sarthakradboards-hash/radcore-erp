// Agents (D-055): who they are, what each earns, and which of them a sale may name.
import { agents, salesTx } from '@radcore/db/sales';
import { getPartyById } from '@radcore/lib-accounts';
import type { In, Out } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';
import type { listAgentNames, listAgents, saveAgent } from '../contract.ts';
import { partyName, partyNames } from './party-names.ts';

export async function listAgentsByName(ctx: Ctx): Promise<Out<typeof listAgents>> {
  const rows = await salesTx(ctx).select({ partyId: agents.partyId, basis: agents.basis, figure: agents.figure, active: agents.active }).from(agents);
  const names = await partyNames(ctx, rows.map((r) => r.partyId));
  return { items: rows.map((r) => ({ ...r, basis: r.basis as 'percent' | 'fixed', figure: r.figure as Out<typeof listAgents>['items'][number]['figure'],
    name: names.get(r.partyId) ?? '' })).toSorted((a, b) => a.name.localeCompare(b.name)) };
}

export async function agentNames(ctx: Ctx): Promise<Out<typeof listAgentNames>> {
  const rows = await salesTx(ctx).select({ id: agents.partyId }).from(agents).where(eq(agents.active, true));
  const names = await partyNames(ctx, rows.map((r) => r.id));
  return { items: rows.map(({ id }) => ({ id, name: names.get(id) ?? '' })).toSorted((a, b) => a.name.localeCompare(b.name)) };
}

export async function saveAgentRate(ctx: Ctx, { partyId, ...rate }: In<typeof saveAgent>): Promise<Out<typeof saveAgent>> {
  const party = await getPartyById(ctx, { id: partyId });
  if (!party.kinds.includes('supplier')) {
    throw new AppError('not_a_supplier', 'An agent is a supplier: mark this party as one first');
  }
  await salesTx(ctx).insert(agents).values({ partyId, ...rate }).onConflictDoUpdate({ target: agents.partyId, set: rate });
  return {};
}

/** The agent a document names, as its screen shows them. */
export const agentNamed = async (ctx: Ctx, id: string | null) => (id === null ? null : { id, name: await partyName(ctx, id) });

/** The agent a sale is saved with: `given` left out keeps `current`. The route's own keys say who may name one; a newly
 * named one must be switched on (`not_an_agent`). */
export async function agentFor(ctx: Ctx, given: string | null | undefined, current: string | null): Promise<string | null> {
  if (given === undefined || given === current) return current;
  if (given === null) return null;
  const [row] = await salesTx(ctx).select({ active: agents.active }).from(agents).where(eq(agents.partyId, given));
  if (row?.active !== true) {
    const message = 'Choose an agent who is switched on';
    throw new AppError('not_an_agent', message, [{ path: ['agentId'], code: 'not_an_agent', message }]);
  }
  return given;
}
