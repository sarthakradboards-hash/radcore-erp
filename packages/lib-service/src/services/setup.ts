// Workshop setup (ADR-011 §4, §6, §11; W11, RAD-190), under jobs:setup: product types and their checklists, models
// and spare parts. Models and parts are items (lib-stock); a part's price is the default price list's rate today
// (lib-sales' salePrice). Nothing is deleted but a rewritten checklist's or part's fits; every change is audited.
import { checklistItems, productTypes, serviceModels, servicePartFits, serviceParts, serviceTx } from '@radcore/db/service';
import type { In, Out } from '@radcore/lib-common';
import { AppError, type Ctx, found, insertOne, today } from '@radcore/lib-platform';
import { salePrice } from '@radcore/lib-sales';
import { itemLabels } from '@radcore/lib-stock';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type {
  createProductType, getServiceSetup, listServiceParts, putChecklist, putServiceModel, putServicePart, updateProductType,
} from '../contract.ts';

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** GET /service/setup: every type with its checklist, and every model with its item's SKU and name. */
export async function serviceSetup(ctx: Ctx): Promise<Out<typeof getServiceSetup>> {
  const tx = serviceTx(ctx);
  const types = await tx.select({ id: productTypes.id, name: productTypes.name, active: productTypes.active }).from(productTypes)
    .orderBy(asc(productTypes.nameKey));
  const lines = await tx.select().from(checklistItems).orderBy(asc(checklistItems.position));
  const models = await tx.select().from(serviceModels);
  const labels = await itemLabels(ctx, models.map((m) => m.itemId));
  return {
    types: types.map((t) => ({ ...t, checklist: lines.filter((l) => l.productTypeId === t.id).map((l) => l.text) })),
    models: models.map((m) => ({ itemId: m.itemId, sku: labels.get(m.itemId)?.sku ?? '', name: labels.get(m.itemId)?.name ?? '',
      productTypeId: m.productTypeId, warrantyMonths: m.warrantyMonths })).toSorted(byName),
  };
}

/** POST /service/product-types. */
export async function addProductType(ctx: Ctx, { name }: In<typeof createProductType>): Promise<Out<typeof createProductType>> {
  return insertOne(serviceTx(ctx).insert(productTypes).values({ name }).returning({ id: productTypes.id }));
}

/** PUT /service/product-types/:id. */
export async function changeProductType(ctx: Ctx, { id, ...set }: In<typeof updateProductType>): Promise<Out<typeof updateProductType>> {
  await found(serviceTx(ctx).update(productTypes).set(set).where(eq(productTypes.id, id)).returning({ id: productTypes.id }),
    'There is no such product type');
  return {};
}

/** PUT /service/product-types/:id/checklist: the type's row is locked first, so two rewrites take turns. */
export async function setChecklist(ctx: Ctx, { id, items }: In<typeof putChecklist>): Promise<Out<typeof putChecklist>> {
  const tx = serviceTx(ctx);
  await found(tx.select({ id: productTypes.id }).from(productTypes).where(eq(productTypes.id, id)).for('update'), 'There is no such product type');
  // A line whose text stands keeps its id, so the ticks on jobs stay on that line (ADR-011 §6); the rest are deleted or new.
  const old = await tx.select().from(checklistItems).where(eq(checklistItems.productTypeId, id));
  const keep = items.map((text) => { const i = old.findIndex((o) => o.text === text); return i < 0 ? null : old.splice(i, 1)[0]; });
  if (old.length > 0) await tx.delete(checklistItems).where(inArray(checklistItems.id, old.map((o) => o.id)));
  for (const [n, row] of keep.entries()) {
    if (row === null || row === undefined) await tx.insert(checklistItems).values({ productTypeId: id, position: n + 1, text: items[n] ?? '' });
    else if (row.position !== n + 1) await tx.update(checklistItems).set({ position: n + 1 }).where(eq(checklistItems.id, row.id));
  }
  return {};
}

/** PUT /service/models/:itemId: its row is written (and locked) first; a type that would leave a part of another type
 * fitting it is refused (`model_has_parts`), the write rolled back with the request. */
export async function setServiceModel(ctx: Ctx, { itemId, ...set }: In<typeof putServiceModel>): Promise<Out<typeof putServiceModel>> {
  const tx = serviceTx(ctx);
  await tx.insert(serviceModels).values({ itemId, ...set }).onConflictDoUpdate({ target: serviceModels.itemId, set });
  const fitting = await tx.select({ type: serviceParts.productTypeId }).from(servicePartFits)
    .innerJoin(serviceParts, eq(serviceParts.itemId, servicePartFits.partId)).where(eq(servicePartFits.modelId, itemId));
  if (fitting.some((f) => f.type !== set.productTypeId)) {
    throw new AppError('model_has_parts', 'Parts of another product type fit this model: take it off their fits first');
  }
  return {};
}

/** GET /service/parts: a type's parts by name, each with its fits and today's default list rate. */
export async function servicePartsOf(ctx: Ctx, { productTypeId }: In<typeof listServiceParts>): Promise<Out<typeof listServiceParts>> {
  const tx = serviceTx(ctx);
  const parts = await tx.select().from(serviceParts).where(eq(serviceParts.productTypeId, productTypeId));
  const ids = parts.map((p) => p.itemId);
  const fits = ids.length === 0 ? [] : await tx.select().from(servicePartFits).where(inArray(servicePartFits.partId, ids));
  const labels = await itemLabels(ctx, ids);
  const on = today();
  const out = [];
  // shortcut: one price lookup per part (lib-sales prices one item at a time); add a batch read if a type's list gets slow.
  for (const p of parts) {
    out.push({ itemId: p.itemId, sku: labels.get(p.itemId)?.sku ?? '', name: labels.get(p.itemId)?.name ?? '', warrantyMonths: p.warrantyMonths,
      active: p.active, fits: fits.filter((f) => f.partId === p.itemId).map((f) => f.modelId),
      // A rate is a price: only with prices:read (ADR-011 §5 keeps prices out of the setup read).
      price: ctx.can('prices:read') ? (await salePrice(ctx, { itemId: p.itemId, on })).rate : null });
  }
  return { parts: out.toSorted(byName) };
}

/** PUT /service/parts/:itemId: the part's row is written (and so locked) before its fits are rewritten. */
export async function setServicePart(ctx: Ctx, { itemId, fits, ...set }: In<typeof putServicePart>): Promise<Out<typeof putServicePart>> {
  const tx = serviceTx(ctx);
  const models = fits.length === 0 ? [] : await tx.select({ id: serviceModels.itemId }).from(serviceModels)
    .where(and(inArray(serviceModels.itemId, fits), eq(serviceModels.productTypeId, set.productTypeId))).for('share');
  if (models.length !== new Set(fits).size) {
    throw new AppError('model_not_of_type', 'A part fits only models of its own product type',
      [{ path: ['fits'], code: 'not_of_type', message: 'Choose models of this product type' }]);
  }
  await tx.insert(serviceParts).values({ itemId, ...set }).onConflictDoUpdate({ target: serviceParts.itemId, set });
  await tx.delete(servicePartFits).where(eq(servicePartFits.partId, itemId));
  if (models.length > 0) await tx.insert(servicePartFits).values(models.map((m) => ({ partId: itemId, modelId: m.id })));
  return {};
}
