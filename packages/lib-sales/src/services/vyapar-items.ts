// Step 2 of moving from Vyapar (M5-16, RAD-162; ADR-009 §14): the items, from an items sheet with one row each, once
// the parties are committed. Each row is checked as POST /items checks an item (an SKU and a barcode once, a unit there
// is, a chassis only on a serialised item, a purchase price only for someone who sees costs), its GST rate against
// lib-gst's for its HSN, and its sale price against a default price list to put it in. A commit adds each category
// not there yet (matched by name whatever its case or spacing), then each item, then the sale prices as a draft of the
// default price list, which goes through the prices approval as any draft does: the import never puts a price in
// force. The column names are this file's own layout; the masked samples (Gate 0) say whether a real export needs
// another spelling.
// The GST rate is checked as at the day before the cut-over, the opening balances' date, or today before it's set.
import { priceLists, salesTx } from '@radcore/db/sales';
import { CUT_OVER_DATE, refuseIfOpeningClosed } from '@radcore/lib-accounts';
import { addDays, dec, formatDate, indiaDate, skuString, unitPriceString } from '@radcore/lib-common';
import { gstRateFor } from '@radcore/lib-gst';
import { amountCell, AppError, importOf, type Ctx, type ImportRow, type RowError } from '@radcore/lib-platform';
import { checkSheetItems, writeSheetItems, type SheetItem } from '@radcore/lib-stock';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { vyaparItemsContract } from '../contract/vyapar.ts';
import { DEFAULT_PRICE_LIST } from './party-price-lists.ts';
import { putRates, startDraft } from './price-lists.ts';

/** A cell left blank is null; anything else must pass `s`. */
const optional = <T>(s: z.ZodType<T, string>) => z.string().trim().transform((v) => (v === '' ? null : v)).pipe(s.nullable());
const yesNo = z.string().trim().toLowerCase().refine((v) => ['', 'yes', 'no'].includes(v), 'Write Yes or No').transform((v) => v === 'yes');
// A price as the sheet writes it ("1,250.50", "₹ 980"), at most a unit price's 6 places, and not below nothing.
const price = amountCell().refine((v) => !v.startsWith('-'), 'A price isn’t below nothing').pipe(unitPriceString());

/** An items sheet's row, by its column names. */
const Row = z.object({
  'SKU': z.string().trim().pipe(skuString()),
  'Name': z.string().trim().min(1, 'Name the item').max(200),
  'Category': z.string().trim().min(1, 'Name the item’s category').max(80),
  'HSN': z.string().trim().regex(/^[0-9]{4}([0-9]{2}){0,2}$/, 'Write the 4, 6 or 8-digit HSN code'),
  // The whole GST, as a percentage: "18", "18%", "0.25".
  'GST Rate': z.string().trim().regex(/^[0-9]{1,2}(\.[0-9]{1,3})?%?$/, 'Write the GST rate as a percentage, such as 18').transform((v) => v.replace('%', '')),
  'Unit': z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Write the unit’s 3-letter code, such as NOS'),
  'Barcode': optional(z.string().regex(/^[!-~]{1,48}$/, 'A barcode is up to 48 letters, digits or symbols, without spaces')),
  'Serialised': yesNo,
  'Chassis': yesNo,
  'Purchase Price': optional(price),
  'Sale Price': optional(price),
});
type ItemRow = z.output<typeof Row>;

const sheetItem = ({ row, value: v }: ImportRow<ItemRow>): SheetItem => ({ row, sku: v['SKU'], name: v['Name'], category: v['Category'],
  hsn: v['HSN'], unit: v['Unit'], barcode: v['Barcode'], serialised: v['Serialised'], hasChassis: v['Chassis'], purchasePrice: v['Purchase Price'] });

/** The default price list's id, if one is set and is still a list. */
async function defaultList(ctx: Ctx): Promise<string | null> {
  const id = ctx.settings.get(DEFAULT_PRICE_LIST);
  if (id === null) return null;
  const [list] = await salesTx(ctx).select({ id: priceLists.id }).from(priceLists).where(eq(priceLists.id, id)).limit(1);
  return list?.id ?? null;
}

/** Each row's item rules (lib-stock's), a chassis only on a serialised item, its GST rate as lib-gst has it for its HSN,
 * and a sale price only with a default price list to put it in. */
async function check(ctx: Ctx, rows: readonly ImportRow<ItemRow>[]): Promise<RowError[]> {
  const problems = await checkSheetItems(ctx, rows.map(sheetItem));
  const cutOver = ctx.settings.get(CUT_OVER_DATE);
  const today = cutOver === null ? indiaDate(new Date()) : addDays(cutOver, -1);
  const rates = new Map<string, string | null>();
  for (const hsn of new Set(rows.map((r) => r.value['HSN']))) {
    rates.set(hsn, await gstRateFor(ctx, hsn, today).then((r) => r.rate, (e: unknown) => {
      if (e instanceof AppError && e.code === 'no_gst_rate') return null;
      throw e;
    }));
  }
  const list = rows.some((r) => r.value['Sale Price'] !== null) ? await defaultList(ctx) : null;
  for (const { row, value: v } of rows) {
    if (v['Chassis'] && !v['Serialised']) problems.push({ row, column: 'Chassis', message: 'Only a serialised item can have a chassis number' });
    const rate = rates.get(v['HSN']) ?? null;
    if (rate === null) {
      problems.push({ row, column: 'HSN', message: `No GST rate covers HSN ${v['HSN']} on ${formatDate(today)}: add it on the GST rates screen first` });
    } else if (!dec(rate).eq(dec(v['GST Rate']))) {
      problems.push({ row, column: 'GST Rate', message: `RadCore’s GST rate for HSN ${v['HSN']} is ${dec(rate).toString()}%, not ${v['GST Rate']}%` });
    }
    if (v['Sale Price'] !== null && list === null) {
      problems.push({ row, column: 'Sale Price', message: 'No default price list is set: choose one in Settings, or leave the sale price blank' });
    }
  }
  return problems.toSorted((a, b) => a.row - b.row);
}

/** The items through lib-stock, then their sale prices as a draft of the default price list. */
async function write(ctx: Ctx, rows: readonly ImportRow<ItemRow>[]): Promise<void> {
  const ids = await writeSheetItems(ctx, rows.map(sheetItem));
  const rates = rows.flatMap(({ row, value: v }) => {
    const itemId = ids.get(row);
    return v['Sale Price'] === null || itemId === undefined ? [] : [{ itemId, rate: v['Sale Price'] }];
  });
  if (rates.length === 0) return;
  const list = await defaultList(ctx);
  if (list === null) throw new Error('A sale price was checked against a default price list that has gone');
  const { draftId } = await startDraft(ctx, { id: list });
  await putRates(ctx, { id: draftId, rates });
}

/** The items step, after the parties, for the API's routes and the worker's import job. */
export const vyaparItems = importOf(vyaparItemsContract, Row, { check, write, after: 'accounts.vyapar-parties',
  open: async (ctx) => refuseIfOpeningClosed(ctx) });
