// GSTR-3B from a month's lines (M5-06, RAD-155; ADR-010 §6, §7; RC-108; CA-13): outward from gst_outward_lines (as
// GSTR-1 reads them), inward from gst_inward_lines, then 6.1's set-off. Pure, so its unit tests reach every box.
// The credit brought forward and the month's 4(B)(2) reversals and 4(D)(1) reclaims are the caller's (gstr3bOf reads
// them through gst_credit_carried and gst_month_adjustments).
// shortcut: 3.2 counts inter-state sales to buyers with no GSTIN only; a composition buyer isn't known on the line yet.
import { dec, roundMoney, type Decimal } from '@radcore/lib-common';
import { out, type OutwardLine } from './gstr1.ts';
import { eachHead, setOff, type ByHead } from './set-off.ts';

/** A purchase line as gst_inward_lines answers it: its sign (1, or -1 for a return or a cancel) and month by date. */
export type InwardLine = {
  documentTable: 'purchase_bills' | 'expenses' | 'supplier_returns' | 'supplier_credits'; documentId: string; lineId: string; documentDate: string; sign: number;
  supplierInvoiceDate: string; registered: boolean; overseas: boolean; intraState: boolean; gstRate: string;
  taxable: string; cgst: string; sgst: string; igst: string; rcmCgst: string | null; rcmSgst: string | null; rcmIgst: string | null;
  creditCgst: string | null; creditSgst: string | null; creditIgst: string | null; creditReason: string | null;
};

type Work = { taxable: Decimal; igst: Decimal; cgst: Decimal; sgst: Decimal; cess: Decimal };
const zero = (): Work => ({ taxable: dec('0'), igst: dec('0'), cgst: dec('0'), sgst: dec('0'), cess: dec('0') });
const add = (w: Work, x: { taxable?: string; igst: string; cgst: string; sgst: string; cess?: string }, sign: number) => {
  w.taxable = w.taxable.plus(dec(x.taxable ?? '0').times(sign));
  for (const h of ['igst', 'cgst', 'sgst'] as const) w[h] = w[h].plus(dec(x[h]).times(sign));
  w.cess = w.cess.plus(dec(x.cess ?? '0').times(sign));
};
const heads = (w: Work): ByHead => eachHead((h) => roundMoney(w[h]));
const sum = (rows: readonly Work[]): Work => rows.reduce((s, w) => ({ taxable: s.taxable.plus(w.taxable), ...eachHead((h) => s[h].plus(w[h])) }), zero());
/** A head never below 0: a month whose notes or returns outrun its sales or credit pays nothing back (auditor-2 on #483). */
const floor0 = (x: string): Decimal => (dec(x).isNegative() ? dec('0') : dec(x));
const atLeast0 = (x: ByHead): ByHead => eachHead((h) => roundMoney(floor0(x[h])));

/** A head's 4(C) plus 4(D)(1) below 0, as a positive amount (0 otherwise): reversals beyond the month's own credit. */
export const shortfall = (x: ByHead): ByHead => atLeast0(eachHead((h) => roundMoney(dec(x[h]).negated())));
const plusHeads = (x: ByHead, y: ByHead): ByHead => eachHead((h) => roundMoney(dec(x[h]).plus(dec(y[h]))));

const rcmOf = (l: InwardLine) => ({ cgst: l.rcmCgst ?? '0', sgst: l.rcmSgst ?? '0', igst: l.rcmIgst ?? '0' });
const creditOf = (l: InwardLine) => ({ cgst: l.creditCgst ?? '0', sgst: l.creditSgst ?? '0', igst: l.creditIgst ?? '0' });

/** A month's GSTR-3B, by ADR-010 §6's boxes and CA-13's mapping. `outward`: the month's gst_outward_lines; `inward`: the
 * month's gst_inward_lines; `broughtForward`: the credit left from earlier months, by head; `reversed` and `reclaimed`: the
 * month's 4(B)(2) and 4(D)(1) entered by a person (gst_adjustments). */
export function buildGstr3b(outward: readonly OutwardLine[], inward: readonly InwardLine[],
  o: { broughtForward: ByHead; reversed?: ByHead; reclaimed?: ByHead }) {
  const live = outward.filter((l) => l.status === 'posted' && !l.late);
  const sign = (l: OutwardLine) => (l.documentTable === 'credit_notes' ? -1 : 1);
  const outOf = (kinds: readonly string[]) => {
    const w = zero();
    for (const l of live.filter((x) => kinds.includes(x.supplyKind))) add(w, l, sign(l));
    return w;
  };
  const taxable = outOf(['taxable']);
  const t32 = new Map<string, Work>();
  for (const l of live.filter((x) => x.supplyKind === 'taxable' && x.buyerGstin === null && x.placeOfSupply !== x.issuerStateCode)) {
    const w = t32.get(l.placeOfSupply) ?? zero();
    add(w, l, sign(l));
    t32.set(l.placeOfSupply, w);
  }

  const rcm = inward.filter((l) => l.rcmCgst !== null);
  const reverseCharge = zero();
  for (const l of rcm) add(reverseCharge, { taxable: l.taxable, ...rcmOf(l) }, l.sign);
  // 4(A): what each line claimed, plus its blocked tax, which 4(B)(1) then takes back (CA-13).
  const box = (rows: readonly InwardLine[], amount: (l: InwardLine) => { cgst: string; sgst: string; igst: string }) => {
    const w = zero();
    for (const l of rows) add(w, amount(l), l.sign);
    return w;
  };
  const ownTax = (l: InwardLine) => (l.rcmCgst === null ? { cgst: l.cgst, sgst: l.sgst, igst: l.igst } : rcmOf(l));
  const claimedOrBlocked = (l: InwardLine) => (l.creditReason === 'blocked' ? ownTax(l) : creditOf(l));
  const counted = (l: InwardLine) => l.creditReason === null || l.creditReason === 'blocked';
  const a2 = box(rcm.filter((l) => l.overseas && counted(l)), claimedOrBlocked);
  const a3 = box(rcm.filter((l) => !l.overseas && counted(l)), claimedOrBlocked);
  // A registered supplier's lines; a composition one's, as it was at posting, has supplier_kind and isn't counted.
  const a5 = box(inward.filter((l) => l.rcmCgst === null && l.registered && counted(l)), claimedOrBlocked);
  const b1 = box(inward.filter((l) => l.creditReason === 'blocked'), ownTax);
  const d2 = box(inward.filter((l) => l.creditReason === 'state' || l.creditReason === 'time_barred'), ownTax);
  const available = sum([a2, a3, a5]);
  const asWork = (x: ByHead | undefined): Work => (x === undefined ? zero() : { taxable: dec('0'), ...eachHead((h) => dec(x[h])) });
  const b2 = asWork(o.reversed);
  const d1 = asWork(o.reclaimed);
  const reversed = sum([b1, b2]);
  const net: Work = { taxable: dec('0'), ...eachHead((h) => available[h].minus(reversed[h])) };
  // Table 5: a composition supplier's lines (supplier_kind, as posted) and every 0% line bought from a registered one, by
  // inter- or intra-state. An unregistered supplier's goes nowhere (ADR-010 §6).
  const t5Value = (intra: boolean) => {
    const w = zero();
    for (const l of inward.filter((x) => x.rcmCgst === null && x.registered && x.intraState === intra && (x.creditReason === 'supplier_kind' || dec(x.gstRate).isZero()))) {
      w.taxable = w.taxable.plus(dec(l.taxable).times(l.sign));
    }
    return roundMoney(w.taxable);
  };

  // The set-off's credit, by head: 4(C) and what was reclaimed (4(D)(1), credit reversed before and claimed again), plus
  // what earlier months carried. Where 4(C) plus 4(D)(1) is below 0, its size is added to that head's tax payable and
  // the credit is the brought-forward alone; any head's credit may then pay it in §7's order, and nothing negative is
  // carried (the architect on RAD-155, from GSTN's 3B advisory of December 2020, para 9; e2e-2 on RAD-169).
  const own = heads(sum([net, d1]));
  const short = shortfall(own);
  const creditAvailable = plusHeads(atLeast0(own), o.broughtForward);
  const t61 = setOff({ liability: plusHeads(atLeast0(heads(taxable)), short), reverseCharge: atLeast0(heads(reverseCharge)), credit: creditAvailable });

  return {
    t31: { a: out(taxable), b: out(zero()), c: out(outOf(['nil', 'exempt'])), d: out(reverseCharge), e: out(outOf(['non_gst'])) },
    t32: [...t32.entries()].toSorted(([a], [b]) => a.localeCompare(b)).map(([placeOfSupply, w]) => ({ placeOfSupply, taxable: roundMoney(w.taxable),
      igst: roundMoney(w.igst) })),
    t4: { a2: heads(a2), a3: heads(a3), a5: heads(a5), b1: heads(b1), b2: heads(b2), c: heads(net), d1: heads(d1), d2: heads(d2) },
    t5: { inter: t5Value(false), intra: t5Value(true) },
    t61: { liability: plusHeads(heads(taxable), short), reverseCharge: heads(reverseCharge), creditAvailable, ...t61 },
  };
}
