// GSTR-1 (M5-04, RAD-154; ADR-010 §1, §3, §14): built from the month's lines in gst_outward_lines, never stored until it's
// filed, and its settings, strict until the CA confirms them (D-08), so the settings screen edits them as they are.
import { gstTx } from '@radcore/db/gst';
import { vGstAdjustments, vGstCompany, vGstCreditCarried, vGstUnpaidCredit, vGstDocumentsIssued, vGstInvoiceAmendments, vGstInwardLines, vGstOutwardLines } from '@radcore/db/views';
import { addDays, dec, financialYear, moneyString, roundMoney } from '@radcore/lib-common';
import { AppError, defineSetting, type Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, gte, inArray, lt, lte, type AnyColumn } from 'drizzle-orm';
import { z } from 'zod';
import type { getGstr1, getGstr1File, getGstr3b, listUnpaidCredit } from '../contract.ts';
import { buildGstr1, type InvoiceAmendment, type IssuedDocument, type OutwardLine } from '../rules/gstr1.ts';
import { fileProblems, gstr1File } from '../rules/gstr1-file.ts';
import { buildGstr3b, type InwardLine } from '../rules/gstr3b.ts';
import { eachHead } from '../rules/set-off.ts';

/** B2C large (Table 5): an inter-state invoice to a buyer with no GSTIN above this, invoice by invoice. 1,00,000 is the
 * limit from 1 August 2024; the CA confirms it before the first return. */
export const B2CL_LIMIT = defineSetting('gst.b2cl_limit', moneyString(), roundMoney('100000'), {
  label: 'B2C large invoice limit',
  description: 'GSTR-1 lists an inter-state invoice to a buyer with no GSTIN one by one (Table 5) when its value is above this. The CA confirms it.',
  input: { kind: 'money' },
});

/** Table 12's HSN summary, by the first this many digits of each HSN (CA-17). */
export const HSN_DIGITS = defineSetting('gst.hsn_digits', z.enum(['4', '6', '8']), '6', {
  label: 'HSN digits in GSTR-1',
  description: 'How many digits of each HSN GSTR-1’s HSN summary (Table 12) groups by. The CA confirms it.',
  input: { kind: 'choice', choices: [{ value: '4', label: '4 digits' }, { value: '6', label: '6 digits' }, { value: '8', label: '8 digits' }] },
});

/** The last day an invoice's GSTIN may be amended (ADR-010 §5, CA-11): this month and day after its financial year ends,
 * 30 November by section 37(3) until the CA says otherwise. */
export const AMENDMENT_LAST_DAY = defineSetting('gst.amendment_last_day', 
  // A day every year has, so the last day it names is a real date.
  z.string().regex(/^(02-(0[1-9]|1\d|2[0-8])|(0[13-9]|1[0-2])-(0[1-9]|[12]\d|30)|(0[13578]|1[02])-31)$/), '11-30', {
  label: 'Last day to amend an invoice',
  description: 'An invoice’s buyer GSTIN can be corrected (GSTR-1 Table 9A) until this month and day after its financial year ends (MM-DD). The CA confirms it.',
  input: { kind: 'text' },
});

/** The first day of the month after `month` (YYYY-MM). */
const monthAfter = (month: string): string => {
  const [y, m] = month.split('-').map((x) => Number.parseInt(x, 10));
  return m === 12 ? `${(y ?? 0) + 1}-01-01` : `${y ?? 0}-${String((m ?? 0) + 1).padStart(2, '0')}-01`;
};
/** A date column within `month`. */
const inMonth = (column: AnyColumn, month: string) => and(gte(column, `${month}-01`), lt(column, monthAfter(month)));
// In document order, so a table's rows come in the same order every time, on the screen and in the file.
const outwardOrder = [asc(vGstOutwardLines.documentDate), asc(vGstOutwardLines.documentTable), asc(vGstOutwardLines.documentNumber), asc(vGstOutwardLines.lineId)];
const outwardOf = (ctx: Ctx, month: string) => gstTx(ctx).select().from(vGstOutwardLines).where(inMonth(vGstOutwardLines.documentDate, month)).orderBy(...outwardOrder);
const inwardOf = (ctx: Ctx, month: string) => gstTx(ctx).select().from(vGstInwardLines).where(inMonth(vGstInwardLines.documentDate, month));

/** GET /gst/returns/gstr1: the month's lines, by each document's own business date, into ADR-010 §3's tables. */
export async function gstr1Of(ctx: Ctx, { month }: z.output<(typeof getGstr1)['input']>): Promise<z.input<(typeof getGstr1)['output']>> {
  const rows = await outwardOf(ctx, month);
  const issued = await gstTx(ctx).select({ documentType: vGstDocumentsIssued.documentType, documentNumber: vGstDocumentsIssued.documentNumber,
    status: vGstDocumentsIssued.status }).from(vGstDocumentsIssued)
    .where(inMonth(vGstDocumentsIssued.documentDate, month));
  const amendments = await gstTx(ctx).select().from(vGstInvoiceAmendments).where(inMonth(vGstInvoiceAmendments.businessDate, month))
    .orderBy(asc(vGstInvoiceAmendments.amendmentNo), asc(vGstInvoiceAmendments.invoiceId));
  const amended = [...new Set(amendments.map((a) => a.invoiceId ?? ''))];
  const amendedLines = amended.length === 0 ? [] : await gstTx(ctx).select().from(vGstOutwardLines)
    .where(and(eq(vGstOutwardLines.documentTable, 'invoices'), inArray(vGstOutwardLines.documentId, amended))).orderBy(...outwardOrder);
  const built = buildGstr1(rows as OutwardLine[], { b2clLimit: ctx.settings.get(B2CL_LIMIT), hsnDigits: Number.parseInt(ctx.settings.get(HSN_DIGITS), 10),
    issued: issued as IssuedDocument[], amendments: amendments as InvoiceAmendment[], amendedLines: amendedLines as OutwardLine[] });
  return { month, ...built };
}

/** GET /gst/returns/gstr3b: the month's outward lines (as GSTR-1 reads them) and inward lines, each by its own date, into
 * ADR-010 §6's boxes and 6.1's set-off, from the credit the latest filed 3B before it carried forward (§7). */
export async function gstr3bOf(ctx: Ctx, { month }: z.output<(typeof getGstr3b)['input']>): Promise<z.input<(typeof getGstr3b)['output']>> {
  const outward = await outwardOf(ctx, month);
  const inward = await inwardOf(ctx, month);
  const [carried] = await gstTx(ctx).select().from(vGstCreditCarried).where(lt(vGstCreditCarried.month, `${month}-01`))
    .orderBy(desc(vGstCreditCarried.month)).limit(1);
  const head = (x: string | null | undefined) => roundMoney(x ?? '0');
  const adjustments = await gstTx(ctx).select().from(vGstAdjustments).where(eq(vGstAdjustments.month, `${month}-01`));
  const total = (kind: string) => {
    const of = adjustments.filter((a) => a.kind === kind);
    return eachHead((h) => roundMoney(of.reduce((s, a) => s.plus(dec(a[h] ?? '0')), dec('0'))));
  };
  return { month, ...buildGstr3b(outward as OutwardLine[], inward as InwardLine[], { broughtForward: eachHead((h) => head(carried?.[h])),
    reversed: total('reversal'), reclaimed: total('reclaim') }) };
}

/** Section 16(4) for a 3B filed on `filedOn` (ADR-010 §10, CA-12): the credit its month's lines claim, by head, on
 * supplier invoices whose financial year ended before the 30 November just gone, net of returns and cancels. Marking the
 * 3B filed refuses it unless 4(B)(2) reverses at least that much (credit_time_barred). */
export async function timeBarredCredit(ctx: Ctx, month: string, filedOn: string) {
  const lines = await inwardOf(ctx, month);
  const late = lines.filter((l) => l.creditReason === null && l.supplierInvoiceDate !== null
    && `${financialYear(l.supplierInvoiceDate).end.slice(0, 4)}-11-30` < filedOn);
  const by = (h: 'creditIgst' | 'creditCgst' | 'creditSgst') => roundMoney(late.reduce((s, l) => s.plus(dec(l[h] ?? '0').times(l.sign ?? 1)), dec('0')));
  return { igst: by('creditIgst'), cgst: by('creditCgst'), sgst: by('creditSgst'), cess: roundMoney('0') };
}

/** GET /gst/returns/gstr3b/unpaid: oldest first. */
export async function unpaidCreditOf(ctx: Ctx, { asAt }: z.output<(typeof listUnpaidCredit)['input']>): Promise<z.input<(typeof listUnpaidCredit)['output']>> {
  const rows = await gstTx(ctx).select().from(vGstUnpaidCredit).where(lte(vGstUnpaidCredit.invoiceDate, addDays(asAt, -180)))
    .orderBy(asc(vGstUnpaidCredit.invoiceDate), asc(vGstUnpaidCredit.documentId));
  const daysTo = (from: string) => Math.round((Date.parse(asAt) - Date.parse(from)) / 86_400_000);
  return { items: rows.map((r) => ({ documentTable: r.documentTable as 'purchase_bills' | 'expenses', documentId: r.documentId ?? '', number: r.number,
    businessDate: r.businessDate ?? '', invoiceDate: r.invoiceDate ?? '', partyId: r.partyId ?? '', partyName: r.partyName ?? '', unpaid: roundMoney(dec(r.total ?? '0').minus(dec(r.paid ?? '0'))),
    credit: roundMoney(r.credit ?? '0'), days: daysTo(r.invoiceDate ?? asAt) })) };
}

/** GET /gst/returns/gstr1/file: GSTR-1's tables (gstr1Of, in this request's snapshot) as GSTN's portal file, once every
 * check before a file passes (ADR-010 §10); else the first problem's code, with all of them as issues. */
export async function gstr1FileOf(ctx: Ctx, { month }: z.output<(typeof getGstr1File)['input']>): Promise<z.input<(typeof getGstr1File)['output']>> {
  const [company] = await gstTx(ctx).select().from(vGstCompany).limit(1);
  if (company?.gstin == null) throw new AppError('company_profile_incomplete', 'Set the company\u2019s GSTIN first');
  const built = await gstr1Of(ctx, { month });
  const problems = fileProblems(built as never, company.gstin);
  const [first] = problems;
  if (first !== undefined) {
    throw new AppError(first.code, first.message, problems.map((p) => ({ path: ['month'], code: p.code, message: p.message })));
  }
  const file = gstr1File(built as never, company.gstin, month);
  return { fileName: `GSTR1_${company.gstin}_${file.fp}.json`, file };
}
