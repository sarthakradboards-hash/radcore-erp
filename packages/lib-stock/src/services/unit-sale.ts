// What a unit's page needs of the unit itself (RAD-273).
import { stockTx, units } from '@radcore/db/stock';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';

export async function unitSaleLine(ctx: Ctx, id: string): Promise<{ itemId: string; ownership: string; saleLineId: string | null }> {
  const [unit] = await stockTx(ctx).select({ itemId: units.itemId, ownership: units.ownership, saleLineId: units.saleLineId })
    .from(units).where(eq(units.id, id));
  if (unit === undefined) throw new AppError('not_found', 'There is no such unit');
  return unit;
}
