// What waits in purchasing, for Home (RAD-194): each count is its list's rows for that status, in the same scope (E7).
import { purchaseBills, purchaseOrders, purchasingTx } from '@radcore/db/purchasing';
import type { Out } from '@radcore/lib-common';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, count, eq } from 'drizzle-orm';
import type { countPurchasing } from '../contract.ts';

/** GET /purchasing/counts (purchasing:read). */
export async function purchasingCounts(ctx: Ctx): Promise<Out<typeof countPurchasing>> {
  const [o] = await purchasingTx(ctx).select({ n: count() }).from(purchaseOrders)
    .where(and(eq(purchaseOrders.status, 'placed'), listScope(ctx, 'purchasing:read', purchaseOrders.createdBy)));
  const [b] = await purchasingTx(ctx).select({ n: count() }).from(purchaseBills)
    .where(and(eq(purchaseBills.status, 'draft'), listScope(ctx, 'purchasing:read', purchaseBills.createdBy)));
  return { ordersPlaced: o?.n ?? 0, billsDraft: b?.n ?? 0 };
}
