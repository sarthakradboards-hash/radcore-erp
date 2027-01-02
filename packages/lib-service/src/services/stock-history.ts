// An item's movement history (D-034) and the serialised units' reads, here because their documents are stock's, sales' and purchasing's, and lib-service is
// the lowest library that may read every side (ADR-001 §3), as the books check does.
import { jobs, serviceTx } from '@radcore/db/service';
import type { In, Out } from '@radcore/lib-common';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { purchaseStockNumbers } from '@radcore/lib-purchasing';
import { salesStockNumbers, unitBuyer } from '@radcore/lib-sales';
import { getUnitById, listMovements, listUnitsPage, stockDocumentNumbers, unitSaleLine } from '@radcore/lib-stock';
import type { getStockUnit, listStockMovements, listStockUnits } from '@radcore/lib-stock/contract';
import { and, desc, eq } from 'drizzle-orm';
import { rowsOf } from './jobs.ts';

const documentNumbers = async (ctx: Ctx, ids: string[]) =>
  new Map([...await stockDocumentNumbers(ctx, ids), ...await salesStockNumbers(ctx, ids), ...await purchaseStockNumbers(ctx, ids)]);

/** A customer's unit's holder: who it was sold to, else whose job brought it in; null to who may read neither. */
async function holder(ctx: Ctx, unitId: string): Promise<string | null> {
  const { saleLineId } = await unitSaleLine(ctx, unitId);
  if (saleLineId !== null) return (await unitBuyer(ctx, saleLineId)).customer?.name ?? null;
  if (!ctx.can('jobs:read')) return null;
  const last = await serviceTx(ctx).select().from(jobs).where(and(eq(jobs.unitId, unitId), listScope(ctx, 'jobs:read', jobs.technicianId)))
    .orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(1);
  return (await rowsOf(ctx, last))[0]?.customer ?? null;
}

/** GET /stock/units. shortcut: a few reads for each unit on the customers' tab; read them together if the tab is slow. */
export async function unitList(ctx: Ctx, input: In<typeof listStockUnits>): Promise<Out<typeof listStockUnits>> {
  const page = await listUnitsPage(ctx, input);
  // Only the customers' own tab shows them.
  if (input.filter.ownership !== 'customer') return page;
  const items = [];
  for (const u of page.items) items.push({ ...u, customer: await holder(ctx, u.id) });
  return { ...page, items };
}

/** GET /stock/units/:id, each event's document named. */
export async function unitTrail(ctx: Ctx, input: In<typeof getStockUnit>): Promise<Out<typeof getStockUnit>> {
  const unit = await getUnitById(ctx, input);
  const numbers = await documentNumbers(ctx, [...new Set(unit.events.map((e) => e.source.id))]);
  return { ...unit, events: unit.events.map((e) => ({ ...e, number: numbers.get(e.source.id) ?? null })) };
}

export async function stockHistory(ctx: Ctx, input: In<typeof listStockMovements>): Promise<Out<typeof listStockMovements>> {
  const page = await listMovements(ctx, input);
  const ids = [...new Set(page.items.map((m) => m.source.id))];
  const numbers = await documentNumbers(ctx, ids);
  return { ...page, items: page.items.map((m) => ({ ...m, number: numbers.get(m.source.id) ?? null })) };
}
