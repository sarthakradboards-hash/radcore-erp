// A unit's page (RAD-273): put together here because lib-service ranks above stock and sales, each asked for its own part.
import { jobs, serviceModels, serviceTx } from '@radcore/db/service';
import { vUnitSales } from '@radcore/db/views';
import type { In, Out } from '@radcore/lib-common';
import { listScope, today, type Ctx } from '@radcore/lib-platform';
import { unitBuyer } from '@radcore/lib-sales';
import { unitSaleLine } from '@radcore/lib-stock';
import { and, desc, eq } from 'drizzle-orm';
import type { getServiceUnit } from '../contract-units.ts';
import { coveredUntil, rowsOf, warrantyFor } from './jobs.ts';

type Warranty = Out<typeof getServiceUnit>['warranty'];

function warrantyOf(sold: boolean, soldOn: string | null, months: number | null): Warranty {
  if (!sold) return { status: 'none', until: null, why: 'not_sold' };
  if (months === null || months === 0) return { status: 'none', until: null, why: 'no_months' };
  if (soldOn === null) return { status: 'none', until: null, why: 'not_invoiced' };
  return { status: warrantyFor(soldOn, months, today()) === 'warranty' ? 'warranty' : 'out_of_warranty', until: coveredUntil(soldOn, months), why: null };
}

/** GET /service/units/:id. */
export async function serviceUnit(ctx: Ctx, { id }: In<typeof getServiceUnit>): Promise<Out<typeof getServiceUnit>> {
  const unit = await unitSaleLine(ctx, id);
  const tx = serviceTx(ctx);
  const sold = unit.ownership === 'customer' && unit.saleLineId !== null;
  // The sale date the desk works from, so the two can't disagree.
  const [billed] = sold ? await tx.select({ soldOn: vUnitSales.soldOn }).from(vUnitSales).where(eq(vUnitSales.unitId, id))
    .orderBy(desc(vUnitSales.soldOn)).limit(1) : [];
  const soldOn = billed?.soldOn ?? null;
  const [model] = await tx.select({ months: serviceModels.warrantyMonths }).from(serviceModels).where(eq(serviceModels.itemId, unit.itemId));
  const past = !ctx.can('jobs:read') ? null : await tx.select().from(jobs).where(and(eq(jobs.unitId, id), listScope(ctx, 'jobs:read', jobs.technicianId)))
    .orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(50);
  return {
    sale: unit.ownership === 'customer' && unit.saleLineId !== null ? { soldOn, ...await unitBuyer(ctx, unit.saleLineId) } : null,
    warranty: warrantyOf(sold, soldOn, model?.months ?? null),
    jobs: past === null ? null : await rowsOf(ctx, past),
  };
}
