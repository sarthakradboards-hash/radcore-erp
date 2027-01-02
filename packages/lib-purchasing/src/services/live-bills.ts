import { purchaseBills, purchasingTx } from '@radcore/db/purchasing';
import type { Ctx } from '@radcore/lib-platform';
import { inArray } from 'drizzle-orm';

/** Which of these bills still stand: there, and not cancelled. For what a bill holds (ADR-008 §7c). `key` is what the
 * caller reads them under; refuses rather than leaves out one outside it, which would free what it holds. */
export async function liveBills(ctx: Ctx, ids: readonly string[], key: 'bills:write' | 'agents:read'): Promise<Set<string>> {
  const found = await purchasingTx(ctx).select({ id: purchaseBills.id, status: purchaseBills.status, owner: purchaseBills.createdBy })
    .from(purchaseBills).where(inArray(purchaseBills.id, [...ids]));
  for (const b of found) ctx.see(key, { owner: b.owner });
  return new Set(found.filter((b) => b.status !== 'cancelled').map((b) => b.id));
}
