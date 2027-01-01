// A unit's page (RAD-273): put together here because lib-service ranks above stock and sales, each asked for its own part.
import { jobs, serviceModels, serviceTx, unitRiders } from '@radcore/db/service';
import { vUnitSales } from '@radcore/db/views';
import { normalisePhone, type In, type Out } from '@radcore/lib-common';
import { AppError, listScope, today, type Ctx } from '@radcore/lib-platform';
import { unitBuyer } from '@radcore/lib-sales';
import { unitSaleLine } from '@radcore/lib-stock';
import { and, desc, eq } from 'drizzle-orm';
import type { getServiceUnit, registerRider } from '../contract-units.ts';
import { coveredUntil, rowsOf, warrantyFor } from './jobs.ts';

type Warranty = Out<typeof getServiceUnit>['warranty'];

// `billed` without a date: a franchise's sale whose rider isn't recorded, so nothing has started (D-054).
function warrantyOf(sold: boolean, billed: { soldOn: string | null } | undefined, months: number | null): Warranty {
  if (!sold) return { status: 'none', until: null, why: 'not_sold' };
  if (months === null || months === 0) return { status: 'none', until: null, why: 'no_months' };
  if (billed === undefined) return { status: 'none', until: null, why: 'not_invoiced' };
  const { soldOn } = billed;
  if (soldOn === null) return { status: 'none', until: null, why: 'no_start' };
  return { status: warrantyFor(soldOn, months, today()) === 'warranty' ? 'warranty' : 'out_of_warranty', until: coveredUntil(soldOn, months), why: null };
}

/** GET /service/units/:id. */
export async function serviceUnit(ctx: Ctx, { id }: In<typeof getServiceUnit>): Promise<Out<typeof getServiceUnit>> {
  const unit = await unitSaleLine(ctx, id);
  const tx = serviceTx(ctx);
  const sold = unit.ownership === 'customer' && unit.saleLineId !== null;
  // The sale date the desk works from, so the two can't disagree.
  const [billed] = sold ? await tx.select({ soldOn: vUnitSales.soldOn, invoicedOn: vUnitSales.invoicedOn, franchise: vUnitSales.franchise })
    .from(vUnitSales).where(eq(vUnitSales.unitId, id)).orderBy(desc(vUnitSales.invoicedOn)).limit(1) : [];
  const [model] = await tx.select({ months: serviceModels.warrantyMonths }).from(serviceModels).where(eq(serviceModels.itemId, unit.itemId));
  const past = !ctx.can('jobs:read') ? null : await tx.select().from(jobs).where(and(eq(jobs.unitId, id), listScope(ctx, 'jobs:read', jobs.technicianId)))
    .orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(50);
  const buyer = unit.ownership === 'customer' && unit.saleLineId !== null ? await unitBuyer(ctx, unit.saleLineId) : null;
  // That it went to a franchise, and who rode it, only to who records riders or may see the sale.
  const told = sold && (ctx.can('units:register') || buyer?.hidden === false);
  // By the sale line it's out on, so a return ends the registration (D-054).
  const franchise = told && billed?.franchise === true;
  const [ridden] = told ? await tx.select({ id: unitRiders.id, name: unitRiders.name, phone: unitRiders.phone, boughtOn: unitRiders.boughtOn })
    .from(unitRiders).where(and(eq(unitRiders.unitId, id), eq(unitRiders.saleLineId, unit.saleLineId ?? ''))) : [];
  return {
    franchise,
    rider: ridden ?? null,
    sale: buyer === null ? null : { soldOn: billed?.invoicedOn ?? null, ...buyer },
    warranty: warrantyOf(sold, billed, model?.months ?? null),
    jobs: past === null ? null : await rowsOf(ctx, past),
  };
}

/** POST /service/units/:id/rider. */
export async function registerUnitRider(ctx: Ctx, { id, name, phone, boughtOn }: In<typeof registerRider>): Promise<Out<typeof registerRider>> {
  const { saleLineId, ownership } = await unitSaleLine(ctx, id);
  const [billed] = await serviceTx(ctx).select({ on: vUnitSales.invoicedOn, franchise: vUnitSales.franchise }).from(vUnitSales)
    .where(eq(vUnitSales.unitId, id)).orderBy(desc(vUnitSales.invoicedOn)).limit(1);
  const billedOn = ownership === 'customer' && billed?.franchise === true ? billed.on : null;
  if (saleLineId === null || billedOn === null) throw new AppError('not_franchise_sale', 'This vehicle isn’t out on an invoice to a franchise');
  if (boughtOn < billedOn || boughtOn > today()) {
    throw new AppError('rider_date', 'The rider bought it on or after our invoice, and not after today',
      [{ path: ['boughtOn'], code: 'rider_date', message: 'Pick a date from our invoice’s to today' }]);
  }
  // The contract held it to a number normalisePhone reads.
  const set = { name, phone: normalisePhone(phone) ?? phone, boughtOn };
  await serviceTx(ctx).insert(unitRiders).values({ unitId: id, saleLineId, ...set })
    .onConflictDoUpdate({ target: [unitRiders.unitId, unitRiders.saleLineId], set });
  return {};
}
