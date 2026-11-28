// The HSN summary over any dates (RAD-160, ADR-009 §13): the posted invoice and credit-note lines in gst_outward_lines,
// summed in the database by part, full HSN, unit, rate and document, then rolled up to gst.hsn_digits (rules/hsn.ts). A
// note past section 34's limit is left out, as GSTR-1 leaves it.
import { gstTx } from '@radcore/db/gst';
import { vGstOutwardLines } from '@radcore/db/views';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, eq, gte, isNotNull, isNull, lte, sum } from 'drizzle-orm';
import type { z } from 'zod';
import type { hsnSummaryContract } from '../contract.ts';
import { hsnSummary, type HsnSum } from '../rules/hsn.ts';
import { HSN_DIGITS } from './returns.ts';

/** GET /reports/hsn-summary. */
export async function hsnSummaryReport(ctx: Ctx, { from, to }: z.output<(typeof hsnSummaryContract)['input']>):
  Promise<z.input<(typeof hsnSummaryContract)['output']>> {
  if (from > to) throw new AppError('from_after_to', 'The report’s first day is after its last');
  const v = vGstOutwardLines;
  // One grouped read a part: B2B where the buyer has a GSTIN, B2C where not.
  const part = async (b2b: boolean): Promise<HsnSum[]> => (await gstTx(ctx).select({ documentTable: v.documentTable, hsn: v.hsn, uqc: v.uqc,
    gstRate: v.gstRate, qty: sum(v.qty), taxable: sum(v.taxable), igst: sum(v.igst), cgst: sum(v.cgst), sgst: sum(v.sgst), cess: sum(v.cess) })
    .from(v).where(and(gte(v.documentDate, from), lte(v.documentDate, to), eq(v.status, 'posted'), eq(v.late, false),
      b2b ? isNotNull(v.buyerGstin) : isNull(v.buyerGstin)))
    .groupBy(v.documentTable, v.hsn, v.uqc, v.gstRate))
    .map((r) => ({ b2b, documentTable: r.documentTable ?? '', hsn: r.hsn ?? '', uqc: r.uqc ?? '', gstRate: r.gstRate ?? '0', qty: r.qty ?? '0',
      taxable: r.taxable ?? '0', igst: r.igst ?? '0', cgst: r.cgst ?? '0', sgst: r.sgst ?? '0', cess: r.cess ?? '0' }));
  const built = hsnSummary([...await part(true), ...await part(false)], Number.parseInt(ctx.settings.get(HSN_DIGITS), 10));
  return { from, to, ...built };
}
