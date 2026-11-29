// Stock valuation's export (M5-14, RAD-160; ADR-009 §13): each item and place's row from the report's own service, a
// page at a time, then the total value. The rate and values are the figures; the export engine masks them without
// cost:read, as the screen does (RAD-89).
import { asPrice, asWritten } from '@radcore/lib-common';
import { exportOf, type Ctx, type ExportRow, type ModuleExport } from '@radcore/lib-platform';
import { stockValuationExport } from '../contract/reads.ts';
import { stockValuation } from './stock-reads.ts';

type Filter = { asAt?: string | undefined; itemId?: string | undefined; locationId?: string | undefined; search?: string | undefined };
// As the screen shows them: a rate to the paise at least, a value to the paise (RAD-99).
const figure = (v: string | { masked: string } | null) => (typeof v === 'string' ? asPrice(v) : null);

const valuationRows = async (ctx: Ctx, filter: Filter, page: { after?: string; limit: number }) => {
  const v = await stockValuation(ctx, { filter, ...page });
  const rows: ExportRow[] = v.items.map((p) => ({ SKU: p.sku, Item: p.name, Place: p.locationName, Unit: p.unit, Quantity: asWritten(p.qty),
    Rate: figure(p.rate), Value: figure(p.value) }));
  if (v.next === null) rows.push({ SKU: null, Item: 'Total', Place: null, Unit: null, Quantity: null, Rate: null, Value: figure(v.totals.value) });
  return { items: rows, next: v.next };
};

/** lib-stock's report exports, for the API's `...defineExport(stockReportExports)` and the worker's export job. */
export const stockReportExports: readonly ModuleExport[] = [exportOf(stockValuationExport, valuationRows)];
