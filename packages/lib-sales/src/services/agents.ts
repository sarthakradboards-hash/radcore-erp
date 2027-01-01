// Agents (D-055): who they are, and what each earns.
import { agents, salesTx } from '@radcore/db/sales';
import { getPartyById } from '@radcore/lib-accounts';
import type { In, Out } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import type { listAgents, saveAgent } from '../contract.ts';
import { partyNames } from './party-names.ts';

export async function listAgentsByName(ctx: Ctx): Promise<Out<typeof listAgents>> {
  const rows = await salesTx(ctx).select({ partyId: agents.partyId, basis: agents.basis, figure: agents.figure, active: agents.active }).from(agents);
  const names = await partyNames(ctx, rows.map((r) => r.partyId));
  return { items: rows.map((r) => ({ ...r, basis: r.basis as 'percent' | 'fixed', figure: r.figure as Out<typeof listAgents>['items'][number]['figure'],
    name: names.get(r.partyId) ?? '' })).toSorted((a, b) => a.name.localeCompare(b.name)) };
}

export async function saveAgentRate(ctx: Ctx, { partyId, ...rate }: In<typeof saveAgent>): Promise<Out<typeof saveAgent>> {
  const party = await getPartyById(ctx, { id: partyId });
  if (!party.kinds.includes('supplier')) {
    throw new AppError('not_a_supplier', 'An agent is a supplier: mark this party as one first');
  }
  await salesTx(ctx).insert(agents).values({ partyId, ...rate }).onConflictDoUpdate({ target: agents.partyId, set: rate });
  return {};
}
