// The HSN summary's export (M5-14, RAD-160; ADR-009 §13): the report's own rows, then its totals, in one page.
import { asWritten } from '@radcore/lib-common';
import { exportOf, type Ctx, type ExportRow, type ModuleExport } from '@radcore/lib-platform';
import { hsnSummaryExport } from '../contract.ts';
import { hsnSummaryReport } from './hsn-summary.ts';

type Tax = { taxable: string; igst: string; cgst: string; sgst: string; cess: string };
const taxes = (t: Tax) => ({ Taxable: t.taxable, IGST: t.igst, CGST: t.cgst, SGST: t.sgst, Cess: t.cess });

const hsnRows = async (ctx: Ctx, filter: { from: string; to: string }) => {
  const h = await hsnSummaryReport(ctx, filter);
  const rows: ExportRow[] = h.rows.map((r) => ({ Part: r.part.toUpperCase(), HSN: r.hsn, UQC: r.uqc, Rate: asWritten(r.rate), Quantity: asWritten(r.qty), ...taxes(r) }));
  rows.push({ Part: 'Total', HSN: null, UQC: null, Rate: null, Quantity: null, ...taxes(h.totals) });
  return { items: rows, next: null };
};

/** lib-gst's report exports, for the API's `...defineExport(gstReportExports)` and the worker's export job. */
export const gstReportExports: readonly ModuleExport[] = [exportOf(hsnSummaryExport, hsnRows)];
