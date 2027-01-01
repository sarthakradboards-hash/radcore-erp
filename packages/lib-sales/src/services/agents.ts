// Agents (D-055): who they are, and what each earns.
import { agents, salesTx } from '@radcore/db/sales';
import { getPartyById } from '@radcore/lib-accounts';
import type { In, Out } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';
import type { listAgents, saveAgent } from '../contract.ts';
import { partyNames } from './party-names.ts';

export async function listAgentsByName(ctx: Ctx): Promise<Out<typeof listAgents>> {
  const rows = await salesTx(ctx).select({ partyId: agents.partyId, basis: agents.basis, figure: agents.figure, active: agents.active,
    updatedAt: agents.updatedAt }).from(agents);
  const names = await partyNames(ctx, rows.map((r) => r.partyId));
  return { items: rows.map(({ updatedAt, ...r }) => ({ ...r, version: updatedAt.toISOString(), basis: r.basis as 'percent' | 'fixed', figure: r.figure as Out<typeof listAgents>['items'][number]['figure'],
    name: names.get(r.partyId) ?? '' })).toSorted((a, b) => a.name.localeCompare(b.name)) };
}

export async function saveAgentRate(ctx: Ctx, { partyId, version, ...rate }: In<typeof saveAgent>): Promise<Out<typeof saveAgent>> {
  const party = await getPartyById(ctx, { id: partyId });
  if (!party.kinds.includes('supplier')) {
    throw new AppError('not_a_supplier', 'An agent is a supplier: mark this party as one first');
  }
  const tx = salesTx(ctx);
  const [now] = await tx.select({ updatedAt: agents.updatedAt }).from(agents).where(eq(agents.partyId, partyId)).for('update');
  const saved = (now?.updatedAt.toISOString() ?? null) !== version ? []
    : now === undefined ? await tx.insert(agents).values({ partyId, ...rate }).onConflictDoNothing().returning({ partyId: agents.partyId })
    : await tx.update(agents).set(rate).where(eq(agents.partyId, partyId)).returning({ partyId: agents.partyId });
  if (saved.length === 0) throw new AppError('version_changed', 'This agent’s terms have changed: look at them again');
  return {};
}
