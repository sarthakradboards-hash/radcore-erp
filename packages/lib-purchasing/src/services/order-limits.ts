// PO limits (ADR-008 §5, RAD-136): from what total with GST a PO needs someone else's approval, by its placer's role:
// that amount or more waits. A role with no limit of its own takes purchasing.order_limit_default: 5,000.00
// (Sarthak, 1 Jan). At 0 every PO is approved. Set as sales' discount limits are.
import { purchaseOrderLimits, purchasingTx } from '@radcore/db/purchasing';
import { moneyString, type Money } from '@radcore/lib-common';
import { AppError, defineSetting, saveSetting, type Ctx } from '@radcore/lib-platform';
import { asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { listPurchaseOrderLimits, setPurchaseOrderLimit } from '../contract.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** The limit for a role with none of its own. */
export const ORDER_LIMIT_DEFAULT = defineSetting<string>('purchasing.order_limit_default', moneyString(), '5000.00', {
  label: 'Purchase order limit',
  description: 'From this total with GST, a purchase order placed by a person whose role has no limit of its own needs '
    + 'approval. 0 sends every purchase order for approval.',
  input: { kind: 'money' },
});

/** The principal's limit, whoever places or changes the PO: their role's own, else the default. A job or a person with
 * no role has the default. */
export async function orderLimitOf(ctx: Ctx): Promise<Money> {
  const role = ctx.principal.kind === 'user' ? ctx.principal.role : undefined;
  const [own] = role === undefined ? [] : await purchasingTx(ctx).select({ maxTotal: purchaseOrderLimits.maxTotal })
    .from(purchaseOrderLimits).where(eq(purchaseOrderLimits.role, role));
  return (own?.maxTotal ?? ctx.settings.get(ORDER_LIMIT_DEFAULT)) as Money;
}

/** GET /purchasing/order-limits (purchasing:read). */
export async function listOrderLimits(ctx: Ctx): Promise<Out<typeof listPurchaseOrderLimits>> {
  const roles = await purchasingTx(ctx).select({ role: purchaseOrderLimits.role, maxTotal: purchaseOrderLimits.maxTotal })
    .from(purchaseOrderLimits).orderBy(asc(purchaseOrderLimits.role));
  return { defaultMaxTotal: ctx.settings.get(ORDER_LIMIT_DEFAULT), roles };
}

/** PUT /purchasing/order-limits (purchasing:approve): a role's limit set or cleared, or the default (null resets it to
 * 5,000.00). The reason was kept by the handler. */
export async function setOrderLimit(ctx: Ctx, { role, maxTotal }: In<typeof setPurchaseOrderLimit>): Promise<Out<typeof setPurchaseOrderLimit>> {
  if (role === null) {
    await saveSetting(ctx, ORDER_LIMIT_DEFAULT, maxTotal);
    return {};
  }
  const tx = purchasingTx(ctx);
  if (maxTotal === null) {
    await tx.delete(purchaseOrderLimits).where(eq(purchaseOrderLimits.role, role));
    return {};
  }
  try {
    await tx.insert(purchaseOrderLimits).values({ role, maxTotal }).onConflictDoUpdate({ target: purchaseOrderLimits.role, set: { maxTotal } });
  } catch (e) {
    if ((e as { cause?: { constraint?: string } }).cause?.constraint === 'purchase_order_limits_role_roles_key_fk') {
      throw new AppError('unknown_role', 'There is no such role', [{ path: ['role'], code: 'unknown', message: 'Choose a role' }]);
    }
    throw e;
  }
  return {};
}
