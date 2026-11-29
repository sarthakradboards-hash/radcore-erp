// The HSN summary over any dates (RAD-160, ADR-009 §13), as GSTR-1's Table 12 sums a month (ADR-010 §3): by part (B2B
// for a buyer with a GSTIN, else B2C), the HSN's first `digits` digits, the unit and the rate, net of credit notes (a value
// note moves no quantity). Pure, over the database's sums by full HSN, so the rounding up to fewer digits is tested here.
import { dec, roundMoney, type Decimal, type Money } from '@radcore/lib-common';

/** One group the database summed: a part, a full HSN, a unit, a rate and a document table, with its heads. */
export type HsnSum = { b2b: boolean; documentTable: string; hsn: string; uqc: string; gstRate: string; qty: string; taxable: string; igst: string;
  cgst: string; sgst: string; cess: string };
export type HsnRow = { part: 'b2b' | 'b2c'; hsn: string; uqc: string; rate: string; qty: string; taxable: Money; igst: Money; cgst: Money;
  sgst: Money; cess: Money };

const HEADS = ['qty', 'taxable', 'igst', 'cgst', 'sgst', 'cess'] as const;
type Sums = Record<(typeof HEADS)[number], Decimal>;
const zero = (): Sums => ({ qty: dec('0'), taxable: dec('0'), igst: dec('0'), cgst: dec('0'), sgst: dec('0'), cess: dec('0') });

/** The summary's rows, by part, then HSN, unit and rate, and their totals. A note's sums are taken off its group. */
export function hsnSummary(sums: readonly HsnSum[], digits: number): { rows: HsnRow[]; totals: Omit<HsnRow, 'part' | 'hsn' | 'uqc' | 'rate' | 'qty'> } {
  const groups = new Map<string, { head: Omit<HsnRow, 'qty' | 'taxable' | 'igst' | 'cgst' | 'sgst' | 'cess'>; s: Sums }>();
  const total = zero();
  for (const g of sums) {
    const head = { part: g.b2b ? 'b2b' as const : 'b2c' as const, hsn: g.hsn.slice(0, digits), uqc: g.uqc, rate: g.gstRate };
    const key = `${head.part} ${head.hsn} ${head.uqc} ${head.rate}`;
    const at = groups.get(key) ?? { head, s: zero() };
    const sign = g.documentTable === 'credit_notes' ? -1 : 1;
    for (const h of HEADS) {
      at.s[h] = at.s[h].plus(dec(g[h]).times(sign));
      total[h] = total[h].plus(dec(g[h]).times(sign));
    }
    groups.set(key, at);
  }
  const money = (s: Sums) => ({ taxable: roundMoney(s.taxable), igst: roundMoney(s.igst), cgst: roundMoney(s.cgst), sgst: roundMoney(s.sgst),
    cess: roundMoney(s.cess) });
  const rows = [...groups.values()].map(({ head, s }) => ({ ...head, qty: s.qty.toFixed(), ...money(s) }))
    .toSorted((a, b) => a.part.localeCompare(b.part) || a.hsn.localeCompare(b.hsn) || a.uqc.localeCompare(b.uqc) || dec(a.rate).cmp(dec(b.rate)));
  return { rows, totals: money(total) };
}
