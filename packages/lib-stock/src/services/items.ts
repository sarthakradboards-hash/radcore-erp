// Items, their categories and units of measure (M2-10, RAD-89; ADR-001 §5: lib-stock's). Every write is audited by
// the tables' triggers. A quantity follows its item's unit (RC-162): checkQuantity is what every stock document calls.
import {
  after, batches, itemCategories, itemPictures, items, searchWords, stockMovementBatches, stockMovements, stockTx, units, unitsOfMeasure,
} from '@radcore/db/stock';
import { asQuantity, dec, type In, type Out, type Quantity, type Rate } from '@radcore/lib-common';
import { AppError, type Ctx, cursorOf, found, insertOne, pageRows, readyFile, viewLinks } from '@radcore/lib-platform';
import { and, asc, desc, eq, inArray, isNotNull, or, sum as total } from 'drizzle-orm';
import { z } from 'zod';
import type {
  attachItemPicture, createItem, createItemCategory, getItem, listItemCategories, listItems, listUnitsOfMeasure, removeItemPicture,
  renameItemCategory, updateItem,
} from '../contract.ts';
import { netQty } from '../rules/on-hand.ts';
import { quantityFits } from '../rules/quantity.ts';

type Tx = ReturnType<typeof stockTx>;

const itemColumns = {
  id: items.id, sku: items.sku, name: items.name, categoryId: items.categoryId, hsn: items.hsn, unit: items.unit,
  barcode: items.barcode, serialised: items.serialised, hasChassis: items.hasChassis, active: items.active,
  purchasePrice: items.purchasePrice, weightKg: items.weightKg, minQty: items.minQty,
};
const field = (path: string, code: string, message: string) => [{ path: [path], code, message }];

/** Setting a cost needs cost:read as well as items:write, so nobody sets what they can't see (ADR-001 §7a). A form
 * shown to someone without it has the field masked and never sends it, so their other edits still save. */
function mayWriteCost(ctx: Ctx, input: { purchasePrice?: string | null | undefined }): void {
  if (input.purchasePrice !== undefined && !ctx.can('cost:read')) {
    throw new AppError('forbidden', 'You can’t set a purchase price, as you can’t see costs. Ask an admin if you need to.', field('purchasePrice', 'forbidden', 'You can’t see costs'));
  }
}

/** A unique key's refusal, by its index, as the contract's error: a race the checks before it couldn't see. */
async function uniquely<T>(write: Promise<T>, refusals: Readonly<Record<string, AppError>>): Promise<T> {
  try {
    return await write;
  } catch (e) {
    const refusal = refusals[(e as { cause?: { constraint?: string } }).cause?.constraint ?? ''];
    if (refusal !== undefined) throw refusal;
    throw e;
  }
}
const nameTaken = () => new AppError('name_taken', 'Another category already has this name', field('name', 'taken', 'Choose another name'));
const skuTaken = () => new AppError('sku_taken', 'Another item already has this SKU', field('sku', 'taken', 'Choose another SKU'));
const barcodeTaken = () => new AppError('barcode_taken', 'Another item already has this barcode', field('barcode', 'taken', 'Check the barcode'));

/** The category and unit an item names must both exist. */
async function checkRefs(tx: Tx, { categoryId, unit }: { categoryId?: string | undefined; unit?: string | undefined }) {
  if (categoryId !== undefined && (await tx.select({ id: itemCategories.id }).from(itemCategories).where(eq(itemCategories.id, categoryId)).limit(1)).length === 0) {
    throw new AppError('unknown_category', 'There is no such category', field('categoryId', 'unknown', 'Choose a category'));
  }
  if (unit !== undefined && (await tx.select({ code: unitsOfMeasure.code }).from(unitsOfMeasure).where(eq(unitsOfMeasure.code, unit)).limit(1)).length === 0) {
    throw new AppError('unknown_unit', 'There is no such unit', field('unit', 'unknown', 'Choose a unit'));
  }
}

const MAX_PICTURES = 8;
type ItemRow = Omit<Out<typeof getItem>, 'pictures'>;

/** The items with their pictures in order, each a view link from lib-platform's files (none while it's checked). */
async function withPictures(ctx: Ctx, rows: readonly ItemRow[]): Promise<Out<typeof getItem>[]> {
  const ids = rows.map((r) => r.id);
  const pics = ids.length === 0 ? [] : await stockTx(ctx).select({ itemId: itemPictures.itemId, fileId: itemPictures.fileId })
    .from(itemPictures).where(inArray(itemPictures.itemId, ids)).orderBy(asc(itemPictures.itemId), asc(itemPictures.position));
  const links = await viewLinks(ctx, 'item_picture', pics.map((p) => p.fileId));
  return rows.map((r) => ({ ...r, pictures: pics.filter((p) => p.itemId === r.id).map((p) => ({ fileId: p.fileId, url: links.get(p.fileId) ?? null })) }));
}

/** GET /units-of-measure. */
export async function listUnits(ctx: Ctx): Promise<Out<typeof listUnitsOfMeasure>> {
  return { units: await stockTx(ctx).select({ code: unitsOfMeasure.code, name: unitsOfMeasure.name, decimals: unitsOfMeasure.decimals })
    .from(unitsOfMeasure).orderBy(asc(unitsOfMeasure.code)) };
}

/** GET /item-categories. */
export async function listCategories(ctx: Ctx): Promise<Out<typeof listItemCategories>> {
  return { categories: await stockTx(ctx).select({ id: itemCategories.id, name: itemCategories.name }).from(itemCategories)
    .orderBy(asc(itemCategories.nameKey)) };
}

/** POST /item-categories. */
export async function addCategory(ctx: Ctx, { name }: In<typeof createItemCategory>): Promise<Out<typeof createItemCategory>> {
  return insertOne(uniquely(stockTx(ctx).insert(itemCategories).values({ name }).returning({ id: itemCategories.id }),
    { ux_item_categories_name_key: nameTaken() }));
}

/** PATCH /item-categories/:id. */
export async function renameCategory(ctx: Ctx, { id, name }: In<typeof renameItemCategory>): Promise<Out<typeof renameItemCategory>> {
  const done = await uniquely(stockTx(ctx).update(itemCategories).set({ name }).where(eq(itemCategories.id, id))
    .returning({ id: itemCategories.id }), { ux_item_categories_name_key: nameTaken() });
  if (done.length === 0) throw new AppError('not_found', 'There is no such category');
  return {};
}

/** GET /items: by name, then id, so a page key is unique and paging never skips or repeats. */
export async function listItemsPage(ctx: Ctx, input: In<typeof listItems>): Promise<Out<typeof listItems>> {
  const { items: page, next } = await listItemRows(ctx, input);
  return { items: await withPictures(ctx, page), next };
}

/** GET /items' page without its pictures, for the masters workbook, which signs no picture links (auditor-2 on #205). */
export async function listItemRows(ctx: Ctx, input: In<typeof listItems>): Promise<{ items: ItemRow[]; next: string | null }> {
  const key = cursorOf(z.object({ name: z.string().max(200), id: z.uuid() }), input.after);
  const { search, categoryId, active } = input.filter;
  // Words in the name or SKU, or the whole text as a scanned barcode, whatever its case.
  const words = searchWords([items.name, items.sku], search);
  const rows = await stockTx(ctx).select(itemColumns).from(items)
    .where(and(
      words === undefined ? undefined : or(words, eq(items.barcodeKey, (search ?? '').trim().toUpperCase())),
      categoryId === undefined ? undefined : eq(items.categoryId, categoryId),
      active === undefined ? undefined : eq(items.active, active),
      after([items.name, items.id], key && [key.name, key.id], 'asc'),
    ))
    .orderBy(asc(items.name), asc(items.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ name: last.name, id: last.id }));
  return { items: page, next };
}

/** GET /items/:id. */
export async function getItemById(ctx: Ctx, { id }: In<typeof getItem>): Promise<Out<typeof getItem>> {
  const row = await found(stockTx(ctx).select(itemColumns).from(items).where(eq(items.id, id)).limit(1), 'There is no such item');
  const [answer] = await withPictures(ctx, [row]);
  if (answer === undefined) throw new Error('The item was not answered');
  return answer;
}

/** Each item's first picture as a view link, for another library's picker (the workshop's parts, ADR-011 §6). An item
 * with no ready picture is left out. */
export async function itemPictureUrls(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  const pics = ids.length === 0 ? [] : await stockTx(ctx).select({ itemId: itemPictures.itemId, fileId: itemPictures.fileId })
    .from(itemPictures).where(inArray(itemPictures.itemId, [...ids])).orderBy(desc(itemPictures.position));
  const first = new Map(pics.map((p) => [p.itemId, p.fileId]));
  const links = await viewLinks(ctx, 'item_picture', [...first.values()]);
  return new Map([...first].flatMap(([item, file]) => (links.has(file) ? [[item, links.get(file) ?? '']] : [])));
}

/** Each item's SKU, name and unit, by id, for another library showing the items it refers to (lib-sales' price lists).
 * An id that names no item is left out. */
export async function itemLabels(ctx: Ctx, ids: readonly string[]):
  Promise<Map<string, { sku: string; name: string; unit: string; hsn: string; active: boolean; stocked: boolean; weightKg: string | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: items.id, sku: items.sku, name: items.name, unit: items.unit, hsn: items.hsn,
    active: items.active, stocked: items.stocked, weightKg: items.weightKg }).from(items).where(inArray(items.id, [...ids]));
  // `active` for a document that refuses a switched-off item (a purchase order, RAD-136).
  return new Map(rows.map((r) => [r.id, { sku: r.sku, name: r.name, unit: r.unit, hsn: r.hsn, active: r.active, stocked: r.stocked, weightKg: r.weightKg }]));
}

/** The ids of the items whose name matches every word of `text`, for a search that also finds a job by its model (RAD-189).
 * At most 200. */
export async function itemIdsNamed(ctx: Ctx, text: string): Promise<string[]> {
  const rows = await stockTx(ctx).select({ id: items.id }).from(items).where(searchWords([items.name], text)).limit(200);
  return rows.map((r) => r.id);
}

/** The active service items (not stocked: the service charge, labour), by name, for a service line's picker (ADR-011 §6). */
export async function serviceItems(ctx: Ctx): Promise<{ itemId: string; sku: string; name: string }[]> {
  const rows = await stockTx(ctx).select({ itemId: items.id, sku: items.sku, name: items.name }).from(items)
    .where(and(eq(items.stocked, false), eq(items.active, true))).orderBy(asc(items.name));
  return rows;
}

/** Each item's flags for goods coming in (a goods receipt, ADR-008 §6): whether its units are named by serial, and
 * whether each keeps a chassis number (F22). An id that names no item is left out. */
export async function itemFlags(ctx: Ctx, ids: readonly string[]): Promise<Map<string, { serialised: boolean; hasChassis: boolean }>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: items.id, serialised: items.serialised, hasChassis: items.hasChassis }).from(items)
    .where(inArray(items.id, [...ids]));
  return new Map(rows.map((r) => [r.id, { serialised: r.serialised, hasChassis: r.hasChassis }]));
}

/** Each movement's batches, by movement id: the batch (null for "batch unknown"), its number and the quantity, for
 * another library showing what a posted document's lines brought in (a goods receipt's, RAD-137). One read. */
export async function movementBatches(ctx: Ctx, movementIds: readonly string[]):
  Promise<Map<string, { batchId: string | null; batchNo: string | null; qty: string }[]>> {
  const out = new Map<string, { batchId: string | null; batchNo: string | null; qty: string }[]>();
  if (movementIds.length === 0) return out;
  const rows = await stockTx(ctx).select({ movementId: stockMovementBatches.movementId, batchId: stockMovementBatches.batchId,
    batchNo: batches.batchNo, qty: stockMovementBatches.qty }).from(stockMovementBatches)
    .leftJoin(batches, eq(batches.id, stockMovementBatches.batchId))
    .where(inArray(stockMovementBatches.movementId, [...new Set(movementIds)])).orderBy(asc(batches.batchNo));
  for (const r of rows) out.set(r.movementId, [...(out.get(r.movementId) ?? []), { batchId: r.batchId, batchNo: r.batchNo, qty: r.qty }]);
  return out;
}

/** Each batch's number, by id, for another library showing the batches its lines picked (lib-sales' deliveries and
 * returns, ui-2's return form on #293). An id that names no batch is left out. */
export async function batchNumbers(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: batches.id, batchNo: batches.batchNo }).from(batches).where(inArray(batches.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.batchNo]));
}

/** Each batch's number, item and supplier, by id, for a supplier return checking it sends back that supplier's own
 * batches of the item (lib-purchasing, RAD-140). An id that names no batch is left out. */
export async function batchOwners(ctx: Ctx, ids: readonly string[]):
  Promise<Map<string, { batchNo: string; itemId: string; supplierId: string | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: batches.id, batchNo: batches.batchNo, itemId: batches.itemId, supplierId: batches.supplierId })
    .from(batches).where(inArray(batches.id, [...ids]));
  return new Map(rows.map(({ id, ...b }) => [id, b]));
}

/** Each item's purchase price, by id, for a sale's below-cost check when nothing is on hand (RAD-111; lib-sales'
 * checkSale). One read, no pictures; an id that names no item is left out. A cost (ADR-001 §7a): for services only,
 * so a route of its own would need cost:read. */
export async function purchasePrices(ctx: Ctx, ids: readonly string[]): Promise<ReadonlyMap<string, Rate | null>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: items.id, price: items.purchasePrice }).from(items).where(inArray(items.id, [...ids]));
  // A unitPrice() column: numeric(18,6), a Rate.
  return new Map(rows.map((r) => [r.id, r.price as Rate | null]));
}

/** POST /items/:id/pictures: the file must be a ready item picture; it takes the lowest free place, so a gap left by
 * a removed picture is filled. The item's row is locked, so two pictures added at once take turns and never share a
 * place (the auditor on #178: the next after the last could be 8, past the CHECK). */
export async function addItemPicture(ctx: Ctx, { id, fileId }: In<typeof attachItemPicture>): Promise<Out<typeof attachItemPicture>> {
  const tx = stockTx(ctx);
  await found(tx.select({ id: items.id }).from(items).where(eq(items.id, id)).limit(1).for('update'), 'There is no such item');
  await readyFile(ctx, 'item_picture', fileId);
  const taken = new Set((await tx.select({ position: itemPictures.position }).from(itemPictures).where(eq(itemPictures.itemId, id)))
    .map((p) => p.position));
  const position = Array.from({ length: MAX_PICTURES }, (_, i) => i).find((i) => !taken.has(i));
  if (position === undefined) throw new AppError('too_many_pictures', `An item has at most ${MAX_PICTURES} pictures`);
  await uniquely(tx.insert(itemPictures).values({ fileId, itemId: id, position }),
    { item_pictures_pkey: new AppError('picture_attached', 'This picture is already on an item') });
  return {};
}

/** DELETE /items/:id/pictures/:fileId: the picture comes off; the file itself is kept (D-12). */
export async function dropItemPicture(ctx: Ctx, { id, fileId }: In<typeof removeItemPicture>): Promise<Out<typeof removeItemPicture>> {
  const gone = await stockTx(ctx).delete(itemPictures).where(and(eq(itemPictures.itemId, id), eq(itemPictures.fileId, fileId)))
    .returning({ fileId: itemPictures.fileId });
  if (gone.length === 0) throw new AppError('not_found', 'This item has no such picture');
  return {};
}

/** POST /items. */
export async function addItem(ctx: Ctx, input: In<typeof createItem>): Promise<Out<typeof createItem>> {
  mayWriteCost(ctx, input);
  const tx = stockTx(ctx);
  await checkRefs(tx, input);
  return insertOne(uniquely(tx.insert(items).values(input).returning({ id: items.id }),
    { ux_items_sku_key: skuTaken(), ux_items_barcode_key: barcodeTaken() }));
}

/** PATCH /items/:id. The item's row is locked, so two changes take turns and the chassis rule sees the latest. */
export async function changeItem(ctx: Ctx, { id, confirmStock, ...change }: In<typeof updateItem>): Promise<Out<typeof updateItem>> {
  mayWriteCost(ctx, change);
  const tx = stockTx(ctx);
  const now = await found(tx.select({ serialised: items.serialised, hasChassis: items.hasChassis, unit: items.unit, active: items.active }).from(items)
    .where(eq(items.id, id)).limit(1).for('update'), 'There is no such item');
  const next = { serialised: change.serialised ?? now.serialised, hasChassis: change.hasChassis ?? now.hasChassis };
  if (next.hasChassis && !next.serialised) {
    throw new AppError('chassis_needs_serial', 'Only a serialised item can have a chassis number', field('hasChassis', 'needs_serial', 'Make the item serialised first'));
  }
  // ADR-006 §5: the flag stays on once a unit of the item has a chassis number (a trigger refuses it too, RA008).
  if (now.hasChassis && !next.hasChassis && (await tx.select({ id: units.id }).from(units)
    .where(and(eq(units.itemId, id), isNotNull(units.chassisNo))).limit(1)).length > 0) {
    throw new AppError('chassis_numbers_recorded', 'Units of this item already have chassis numbers, so it keeps them',
      field('hasChassis', 'recorded', 'Its vehicles are registered with their chassis numbers'));
  }
  // Once the item has stock, its unit (the decimals its quantities have) and whether it's serialised are what that stock
  // was counted in: changing either would leave movements and units that no longer fit (M2-05, M2-06).
  const unitChanges = change.unit !== undefined && change.unit !== now.unit;
  if ((change.serialised !== undefined && change.serialised !== now.serialised) || unitChanges) {
    const [moved] = await tx.select({ id: stockMovements.id }).from(stockMovements).where(eq(stockMovements.itemId, id)).limit(1);
    if (moved !== undefined) {
      throw new AppError('item_has_stock', 'This item has stock, so its unit and serial numbers stay as they are',
        field(unitChanges ? 'unit' : 'serialised', 'has_stock', 'It has stock movements already'));
    }
  }
  if (change.active === false && now.active && confirmStock !== true) {
    const held = await heldStock(ctx, { itemId: id });
    if (held.length > 0) {
      const qty = held.reduce((s, p) => s.plus(dec(p.qty)), dec('0'));
      throw new AppError('stock_held', `This item still has ${asQuantity(qty)} ${now.unit} in stock. Press Switch off again to switch it off anyway.`);
    }
  }
  await checkRefs(tx, change);
  const fields = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
  if (Object.keys(fields).length > 0) {
    await uniquely(tx.update(items).set(fields).where(eq(items.id, id)), { ux_items_barcode_key: barcodeTaken() });
  }
  return {};
}

/**
 * Refuses a quantity with more decimals than its item's unit allows (RC-162): "1.5" of a Nos item answers
 * `quantity_too_precise`. Every stock document calls this for each line (M2-05 onward), and lists the code.
 */
export async function checkQuantity(ctx: Ctx, itemId: string, quantity: string): Promise<void> {
  const row = await found(stockTx(ctx).select({ decimals: unitsOfMeasure.decimals, unit: unitsOfMeasure.name }).from(items)
    .innerJoin(unitsOfMeasure, eq(unitsOfMeasure.code, items.unit)).where(eq(items.id, itemId)).limit(1), 'There is no such item');
  if (!quantityFits(quantity, row.decimals)) {
    throw new AppError('quantity_too_precise', row.decimals === 0
      ? `${row.unit} are counted whole: enter a quantity without decimals`
      : `${row.unit} take at most ${row.decimals} decimal places`);
  }
}

/** The positions still holding stock of an item, or at a place, with how much: what switching either off asks about
 * first (RAD-278, D-100, D-069). Quantities only. A warning, never the guard: nothing is locked. */
export async function heldStock(ctx: Ctx, of: { itemId: string } | { locationId: string }): Promise<{ itemId: string; qty: Quantity }[]> {
  const rows = await stockTx(ctx).select({ itemId: stockMovements.itemId, locationId: stockMovements.locationId,
    direction: stockMovements.direction, qty: total(stockMovements.qty) }).from(stockMovements)
    .where('itemId' in of ? eq(stockMovements.itemId, of.itemId) : eq(stockMovements.locationId, of.locationId))
    .groupBy(stockMovements.itemId, stockMovements.locationId, stockMovements.direction);
  return [...Map.groupBy(rows, (r) => `${r.itemId} ${r.locationId}`).values()]
    .map((own) => ({ itemId: own[0]!.itemId, qty: netQty(own) })).filter((p) => dec(p.qty).gt(0));
}
