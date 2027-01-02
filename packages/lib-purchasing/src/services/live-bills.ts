import { purchaseBills, purchasingTx } from '@radcore/db/purchasing';
import type { Ctx } from '@radcore/lib-platform';
import { inArray } from 'drizzle-orm';

/** Which of these bills still stand: there, and not cancelled. For what a bill holds (ADR-008 §7c). Refuses rather than
 * leaves out one the reader may not write, which would free what it holds. */
export async function liveBills(ctx: Ctx, ids: readonly string[]): Promise<Set<string>> {
  const found = await purchasingTx(ctx).select({ id: purchaseBills.id, status: purchaseBills.status, owner: purchaseBills.createdBy })
    .from(purchaseBills).where(inArray(purchaseBills.id, [...ids]));
  for (const b of found) ctx.see('bills:write', { owner: b.owner });
  return new Set(found.filter((b) => b.status !== 'cancelled').map((b) => b.id));
}
