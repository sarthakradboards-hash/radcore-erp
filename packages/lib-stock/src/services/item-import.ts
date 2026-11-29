// Stock's half of the Vyapar items step (M5-16, RAD-162; ADR-009 §14): the checks only stock's own tables can answer,
// and the items' writes. lib-sales' step joins them with the GST rate and the sale price (its price lists), since only
// it reaches both (ADR-002 §4: a module's transaction reads and writes its own tables).
import { itemCategories, items, stockTx, unitsOfMeasure } from '@radcore/db/stock';
import type { Rate } from '@radcore/lib-common';
import type { Ctx, RowError } from '@radcore/lib-platform';
import { inArray } from 'drizzle-orm';
import { addItem } from './items.ts';

/** An item as a sheet row gives it, by its row number. */
export type SheetItem = {
  row: number; sku: string; name: string; category: string; hsn: string; unit: string; barcode: string | null;
  serialised: boolean; hasChassis: boolean; purchasePrice: Rate | null;
};


/** An SKU or a barcode twice in the sheet or already an item's, a unit that isn't one, and a purchase price for a
 * person who can't see costs: each that row's problem, by the sheet's own column. */
export async function checkSheetItems(ctx: Ctx, rows: readonly SheetItem[]): Promise<RowError[]> {
  const tx = stockTx(ctx);
  const skus = rows.map((r) => r.sku.toUpperCase());
  const barcodes = rows.flatMap((r) => (r.barcode === null ? [] : [r.barcode.toUpperCase()]));
  const stored = {
    skus: new Set(skus.length === 0 ? [] : (await tx.select({ k: items.skuKey }).from(items).where(inArray(items.skuKey, skus))).map((i) => i.k)),
    barcodes: new Set(barcodes.length === 0 ? [] : (await tx.select({ k: items.barcodeKey }).from(items).where(inArray(items.barcodeKey, barcodes)))
      .map((i) => i.k)),
    units: new Set((await tx.select({ code: unitsOfMeasure.code }).from(unitsOfMeasure)).map((u) => u.code)),
  };
  const seen = { skus: new Set<string>(), barcodes: new Set<string>() };
  const costs = ctx.can('cost:read');
  return rows.flatMap((r) => {
    const out: RowError[] = [];
    const sku = r.sku.toUpperCase();
    if (stored.skus.has(sku) || seen.skus.has(sku)) {
      out.push({ row: r.row, column: 'SKU', message: stored.skus.has(sku) ? 'An item already has this SKU' : 'This SKU is on another row' });
    }
    seen.skus.add(sku);
    const barcode = r.barcode?.toUpperCase();
    if (barcode !== undefined) {
      if (stored.barcodes.has(barcode) || seen.barcodes.has(barcode)) {
        out.push({ row: r.row, column: 'Barcode', message: stored.barcodes.has(barcode) ? 'An item already has this barcode' : 'This barcode is on another row' });
      }
      seen.barcodes.add(barcode);
    }
    if (!stored.units.has(r.unit)) out.push({ row: r.row, column: 'Unit', message: `There’s no unit ${r.unit}: use one from the units list` });
    if (r.purchasePrice !== null && !costs) {
      out.push({ row: r.row, column: 'Purchase Price', message: 'Setting a purchase price needs cost:read: leave it blank, or ask someone who can see costs' });
    }
    return out;
  });
}

/** Each item through addItem, its category the one whose unique key its name has, or a new one; answers each row's
 * item id. The key is the database's own (lower, trimmed, its spaces run together: ux_item_categories_name_key), so a
 * name with a no-break space or another letter case finds the same category the index would (auditor-2 on #544):
 * the insert finds the key taken and answers that category, its row left as it was. */
export async function writeSheetItems(ctx: Ctx, rows: readonly SheetItem[]): Promise<Map<number, string>> {
  const categories = new Map<string, string>();
  const out = new Map<number, string>();
  for (const r of rows) {
    const name = r.category;
    let categoryId = categories.get(name);
    if (categoryId === undefined) {
      const [row] = await stockTx(ctx).insert(itemCategories).values({ name })
        .onConflictDoUpdate({ target: itemCategories.nameKey, set: { name: itemCategories.name } }).returning({ id: itemCategories.id });
      if (row === undefined) throw new Error('The category was not saved');
      categoryId = row.id;
      categories.set(name, categoryId);
    }
    const { id } = await addItem(ctx, { sku: r.sku, name: r.name, categoryId, hsn: r.hsn, unit: r.unit, barcode: r.barcode,
      serialised: r.serialised, hasChassis: r.hasChassis, ...(r.purchasePrice === null ? {} : { purchasePrice: r.purchasePrice }) });
    out.set(r.row, id);
  }
  return out;
}
