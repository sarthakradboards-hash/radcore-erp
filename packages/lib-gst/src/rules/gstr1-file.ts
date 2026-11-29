// GSTR-1's portal file (M5-05, RAD-163; ADR-010 §3, §10; RC-059): buildGstr1's tables as GSTN's "Save GSTR1 data" JSON
// (v5.0, pinned in ../../gstn), and the checks that must pass before a file is offered. Pure, so a test builds every
// section and validates it against GSTN's own schema.
// shortcut: 4C's operator GSTIN and Table 14 (ecom) aren't in the file: every sale is ours until CA-07 says an operator
// sells for us; upgrade with CA-07.
import { dec, GST_STATES, isGstin } from '@radcore/lib-common';
import type { buildGstr1 } from './gstr1.ts';
import { isUqc } from './uqc.ts';

type Built = ReturnType<typeof buildGstr1>;
type Item = Built['table4a'][number]['items'][number];
export type FileProblem = { code: 'gstin_check_digit' | 'uqc_unknown' | 'state_code' | 'doc_ranges'; message: string };

const n = (x: string): number => Number(dec(x).toFixed(2));
/** 2026-11-10 as the portal writes it: 10-11-2026. */
const ddmmyyyy = (d: string): string => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const items = (xs: readonly Item[], heads: 'all' | 'igst' = 'all') => xs.map((i, k) => ({ num: k + 1, itm_det: {
  rt: n(i.rate), txval: n(i.taxable), iamt: n(i.igst), ...(heads === 'all' ? { camt: n(i.cgst), samt: n(i.sgst) } : {}), csamt: n(i.cess) } }));
const byKey = <T, K extends string>(xs: readonly T[], key: (x: T) => K) => {
  const m = new Map<K, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return [...m.entries()];
};
/** GSTN's document natures for Table 13 (doc_num). */
const DOC_NUM: Record<Built['table13'][number]['documentType'], string> = {
  'Invoices for outward supply': '1', 'Credit Note': '5', 'Delivery Challan for job work': '9',
};

/** What must hold before a file is offered (ADR-010 §10): each GSTIN its check digit, each place of supply a state code,
 * each HSN row's unit one of GSTN's, and Table 13's ranges agreeing with its counts. Every problem, not the first. */
export function fileProblems(g: Built, ours: string): FileProblem[] {
  const problems: FileProblem[] = [];
  const gstins: [string, string][] = [['the company', ours], ...g.table4a.map((d) => [`invoice ${d.number ?? ''}`, d.buyerGstin] as [string, string]),
    ...g.table9a.map((d) => [`amended invoice ${d.number ?? ''}`, d.buyerGstin] as [string, string]),
    ...g.table9b.cdnr.map((d) => [`credit note ${d.number ?? ''}`, d.buyerGstin ?? ''] as [string, string])];
  for (const [what, gstin] of gstins) {
    if (!isGstin(gstin)) problems.push({ code: 'gstin_check_digit', message: `The GSTIN ${gstin} on ${what} isn’t valid (its check digit or state)` });
  }
  const places = [...g.table4a, ...g.table5, ...g.table9a, ...g.table9b.cdnr, ...g.table9b.cdnur].map((d) => d.placeOfSupply)
    .concat(g.table7.map((r) => r.placeOfSupply));
  for (const p of new Set(places)) {
    if (!(p in GST_STATES) || p === '96') problems.push({ code: 'state_code', message: `Place of supply ${p} isn’t a state code` });
  }
  for (const r of g.table12) {
    if (!isUqc(r.uqc)) problems.push({ code: 'uqc_unknown', message: `HSN ${r.hsn}'s unit ${r.uqc} isn’t one of GSTN’s (UQC)` });
  }
  for (const s of g.table13) {
    if (s.count < s.cancelled || s.from.localeCompare(s.to) > 0) {
      problems.push({ code: 'doc_ranges', message: `Table 13's ${s.documentType} ${s.series}: ${s.from} to ${s.to}, ${s.count} with ${s.cancelled} cancelled` });
    }
  }
  return problems;
}

/** The file, for the company's GSTIN `ours` and `month` (YYYY-MM). Empty sections are left out, as the portal takes them. */
export function gstr1File(g: Built, ours: string, month: string) {
  const fp = `${month.slice(5, 7)}${month.slice(0, 4)}`;
  const inter = (pos: string) => pos !== ours.slice(0, 2);
  const b2b = byKey([...g.table4a, ...g.table4c], (d) => d.buyerGstin).map(([ctin, docs]) => ({ ctin, inv: docs.map((d) => ({
    inum: d.number ?? '', idt: ddmmyyyy(d.date), val: n(d.value), pos: d.placeOfSupply, rchrg: 'N', inv_typ: 'R', itms: items(d.items) })) }));
  const b2ba = byKey(g.table9a, (d) => d.buyerGstin).map(([ctin, docs]) => ({ ctin, inv: docs.map((d) => ({
    oinum: d.originalNumber ?? '', oidt: ddmmyyyy(d.originalDate), inum: d.number ?? '', idt: ddmmyyyy(d.date), val: n(d.value), pos: d.placeOfSupply,
    rchrg: 'N', inv_typ: 'R', itms: items(d.items) })) }));
  const b2cl = byKey(g.table5, (d) => d.placeOfSupply).map(([pos, docs]) => ({ pos, inv: docs.map((d) => ({
    inum: d.number ?? '', idt: ddmmyyyy(d.date), val: n(d.value), itms: items(d.items, 'igst') })) }));
  const b2cs = g.table7.map((r) => ({ typ: 'OE', sply_ty: inter(r.placeOfSupply) ? 'INTER' : 'INTRA', pos: r.placeOfSupply, rt: n(r.rate),
    txval: n(r.taxable), iamt: n(r.igst), camt: n(r.cgst), samt: n(r.sgst), csamt: n(r.cess) }));
  const note = (d: Built['table9b']['cdnr'][number]) => ({ ntty: 'C', nt_num: d.number ?? '', nt_dt: ddmmyyyy(d.date), val: n(d.value),
    pos: d.placeOfSupply, itms: items(d.items) });
  const cdnr = byKey(g.table9b.cdnr, (d) => d.buyerGstin ?? '').map(([ctin, docs]) => ({ ctin, nt: docs.map((d) => ({ ...note(d), rchrg: 'N',
    inv_typ: 'R' })) }));
  const cdnur = g.table9b.cdnur.map((d) => ({ typ: 'B2CL', ...note(d), itms: items(d.items, 'igst') }));
  const nil = (['INTRB2B', 'INTRAB2B', 'INTRB2C', 'INTRAB2C'] as const).flatMap((sply_ty) => {
    const rows = g.table8.filter((r) => (r.supply === 'inter') === sply_ty.startsWith('INTRB') && (r.buyer === 'registered') === sply_ty.endsWith('B2B'));
    const of = (kind: string) => n(rows.filter((r) => r.kind === kind).reduce((s, r) => s.plus(dec(r.value)), dec('0')).toFixed(2));
    return rows.length === 0 ? [] : [{ sply_ty, nil_amt: of('nil'), expt_amt: of('exempt'), ngsup_amt: of('non_gst') }];
  });
  const hsnRows = (part: 'b2b' | 'b2c') => g.table12.filter((r) => r.part === part).map((r, k) => ({ num: k + 1, hsn_sc: r.hsn, uqc: r.uqc,
    qty: n(r.qty), rt: n(r.rate), txval: n(r.taxable), iamt: n(r.igst), camt: n(r.cgst), samt: n(r.sgst), csamt: n(r.cess) }));
  const docDet = byKey(g.table13, (s) => DOC_NUM[s.documentType]).map(([doc_num, series]) => ({ doc_num, docs: series.map((s, k) => ({
    num: k + 1, from: s.from, to: s.to, totnum: s.count, cancel: s.cancelled, net_issue: s.count - s.cancelled })) }));
  const hsn_b2b = hsnRows('b2b');
  const hsn_b2c = hsnRows('b2c');
  return {
    gstin: ours, fp,
    ...(b2b.length === 0 ? {} : { b2b }), ...(b2ba.length === 0 ? {} : { b2ba }), ...(b2cl.length === 0 ? {} : { b2cl }),
    ...(b2cs.length === 0 ? {} : { b2cs }), ...(cdnr.length === 0 ? {} : { cdnr }), ...(cdnur.length === 0 ? {} : { cdnur }),
    ...(nil.length === 0 ? {} : { nil: { inv: nil } }),
    ...(hsn_b2b.length + hsn_b2c.length === 0 ? {} : { hsn: { ...(hsn_b2b.length === 0 ? {} : { hsn_b2b }), ...(hsn_b2c.length === 0 ? {} : { hsn_b2c }) } }),
    ...(docDet.length === 0 ? {} : { doc_issue: { doc_det_new: docDet } }),
  };
}
