// The parallel month's compare (M5-18, RAD-167; ADR-009 §14; GL-123 to GL-138), with no database: both sides are a
// day's documents and figures, added up the same way.
import { addDays, dec, formatDate, formatMoney, type Decimal } from '@radcore/lib-common';

const DOC_GROUPS = ['sales', 'sales_returns', 'purchases', 'purchase_returns', 'expenses', 'receipts', 'payments'] as const;
export type Group = (typeof DOC_GROUPS)[number];
export const HEADS = ['cgst', 'sgst', 'igst', 'cess'] as const;

/** A document of one side. `numbers` are what it may be known by; `account` is a receipt's or payment's money account. */
export type Doc = { group: Group; numbers: string[]; date: string; party: string; account: string; taxable: Decimal; amount: Decimal }
  & Record<(typeof HEADS)[number], Decimal>;
/** A figure of one side: a total when `name` is ''. */
export type Figure = { figure: string; name: string; value: Decimal };
export type Side = { docs: Doc[]; figures: Figure[] };
export type Row = { figure: string; name: string; issue: 'only_vyapar' | 'only_radcore' | 'amount' | 'party' | 'tax_head' | 'date' | null;
  detail: string | null; vyapar: string | null; radcore: string | null; needsReason: boolean; reason: string | null };

/** A name as both systems may type it. */
export const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const key = (f: { figure: string; name: string }) => `${f.figure}\n${norm(f.name)}`;
const zero = () => dec('0');

/** Adds `value` to the figure, making it when it isn't there. */
export function addTo(figures: Map<string, Figure>, figure: string, name: string, value: Decimal): void {
  const k = key({ figure, name });
  const at = figures.get(k);
  figures.set(k, { figure, name: at?.name ?? name, value: (at?.value ?? zero()).plus(value) });
}

/** The day's totals of the documents, the same for both sides: each group's taxable value and tax by head, receipts and
 * payments by account, and the number of sales. A total with no document is 0, never left out. */
export function figuresOfDocs(docs: readonly Doc[], date: string): Map<string, Figure> {
  const out = new Map<string, Figure>();
  for (const g of DOC_GROUPS) {
    for (const f of g === 'receipts' || g === 'payments' ? [g] : [`${g}.taxable`, ...HEADS.map((h) => `${g}.${h}`)]) addTo(out, f, '', zero());
  }
  addTo(out, 'sales.count', '', zero());
  for (const d of docs.filter((x) => x.date === date)) {
    if (d.group === 'receipts' || d.group === 'payments') {
      addTo(out, d.group, '', d.amount);
      addTo(out, d.group, d.account, d.amount);
      continue;
    }
    addTo(out, `${d.group}.taxable`, '', d.taxable);
    for (const h of HEADS) addTo(out, `${d.group}.${h}`, '', d[h]);
    if (d.group === 'sales') addTo(out, 'sales.count', '', dec('1'));
  }
  return out;
}

/** Each party on its one net balance (receivable less payable; the architect on RAD-167): above 0 it's receivable, below 0
 * payable, so an advance matches whichever column a side writes it in. The totals add those up, never a file's or an
 * account's own. */
export function addBalances(figures: Map<string, Figure>, nets: readonly (readonly [string, Decimal])[]): void {
  const parties = new Map<string, Figure>();
  for (const [name, net] of nets) addTo(parties, 'net', name, net);
  for (const figure of ['receivable', 'payable']) addTo(figures, figure, '', zero());
  for (const { name, value } of parties.values()) {
    if (value.isZero()) continue;
    const figure = value.isNegative() ? 'payable' : 'receivable';
    addTo(figures, figure, '', value.abs());
    addTo(figures, figure, name, value.abs());
  }
}

// The only figures the ₹1 is for (GL-123 to GL-127). Any other, and any added later, is 0.
const ROUNDED = new Set(['sales', 'sales_returns', 'purchases', 'purchase_returns', 'expenses']
  .flatMap((g) => ['taxable', ...HEADS].map((h) => `${g}.${h}`)));

/** Each total, and each named figure that differs. A difference needs a reason, except ₹1 or less on a ROUNDED total
 * where it's the whole of the day's round-off gap (GL-136). A stock value gap is logged as "stock valuation" (GL-134). */
function figureRows(vyapar: readonly Figure[], radcore: readonly Figure[]): Row[] {
  const v = new Map(vyapar.map((f) => [key(f), f]));
  const r = new Map(radcore.map((f) => [key(f), f]));
  const roundGap = (v.get(key({ figure: 'round_off', name: '' }))?.value ?? zero()).minus(r.get(key({ figure: 'round_off', name: '' }))?.value ?? zero()).abs();
  return [...new Set([...v.keys(), ...r.keys()])].flatMap((k) => {
    const a = v.get(k);
    const b = r.get(k);
    const f = a ?? b;
    if (f === undefined) return [];
    const gap = (a?.value ?? zero()).minus(b?.value ?? zero()).abs();
    if (f.name !== '' && gap.isZero()) return [];
    const rounding = ROUNDED.has(f.figure) && gap.lte(1) && gap.eq(roundGap);
    const needsReason = !gap.isZero() && !rounding;
    return [{ figure: f.figure, name: f.name, issue: null, detail: null, vyapar: a?.value.toString() ?? null, radcore: b?.value.toString() ?? null,
      needsReason, reason: needsReason && f.figure === 'stock.value' ? 'stock valuation' : null }];
  });
}

const sameParty = (a: Doc, b: Doc) => norm(a.party) === norm(b.party);
const sameNumber = (a: Doc, b: Doc) => a.numbers.some((n) => n !== '' && b.numbers.some((m) => norm(m) === norm(n)));

/** Each document of `date` found in one system only, or differing in amount, party, tax head or date (GL-138): matched on
 * number, then on party and total. RadCore's documents of the days around are candidates, so a date typed wrongly
 * shows as one. */
function documentRows(vyapar: readonly Doc[], radcore: readonly Doc[], date: string): Row[] {
  const left = [...radcore].sort((a, b) => Number(b.date === date) - Number(a.date === date));
  let open = vyapar.filter((d) => d.date === date);
  const pairs: [Doc, Doc][] = [];
  // Two suppliers may number a bill alike, so the party counts first. A "date differs" guess by party and total alone
  // looks only a week either side: further off, it's more likely another sale of the same price.
  const near = (v: Doc, r: Doc) => r.date >= addDays(v.date, -7) && r.date <= addDays(v.date, 7);
  const passes: ((v: Doc, r: Doc) => boolean)[] = [
    (v, r) => r.date === date && sameNumber(v, r) && sameParty(v, r),
    (v, r) => r.date === date && sameNumber(v, r),
    (v, r) => sameNumber(v, r) && (sameParty(v, r) || v.amount.eq(r.amount)),
    (v, r) => r.date === date && sameParty(v, r) && v.amount.eq(r.amount),
    (v, r) => near(v, r) && sameParty(v, r) && v.amount.eq(r.amount),
  ];
  for (const matches of passes) {
    open = open.filter((v) => {
      const at = left.findIndex((r) => r.group === v.group && matches(v, r));
      const [r] = at < 0 ? [] : left.splice(at, 1);
      if (r !== undefined) pairs.push([v, r]);
      return r === undefined;
    });
  }
  const seen = new Map<string, number>();
  const row = (v: Doc | undefined, r: Doc | undefined, issue: NonNullable<Row['issue']>, detail: string): Row => {
    const d = v ?? r;
    const figure = `document.${d?.group}`;
    const label = `${d?.numbers[0] ?? ''} · ${d?.party ?? ''}`;
    const n = (seen.get(norm(figure + label)) ?? 0) + 1;
    seen.set(norm(figure + label), n);
    return { figure, name: n === 1 ? label : `${label} (${n})`, issue, detail, vyapar: v?.amount.toString() ?? null,
      radcore: r?.amount.toString() ?? null, needsReason: true, reason: null };
  };
  const differing = pairs.flatMap(([v, r]) => {
    const issues: [NonNullable<Row['issue']>, string][] = [];
    if (!sameParty(v, r)) issues.push(['party', `Vyapar ${v.party}, RadCore ${r.party}`]);
    if (!v.amount.eq(r.amount)) issues.push(['amount', `Vyapar ${formatMoney(v.amount.toFixed(2))}, RadCore ${formatMoney(r.amount.toFixed(2))}`]);
    else if (HEADS.some((h) => !v[h].eq(r[h]))) issues.push(['tax_head', 'the tax is under different heads']);
    if (r.date !== date) issues.push(['date', `RadCore dates it ${formatDate(r.date)}`]);
    const [first] = issues;
    return first === undefined ? [] : [row(v, r, first[0], issues.map(([kind, said], n) => (n > 0 && (kind === 'amount' || kind === 'party') ? `${kind}: ${said}` : said)).join('; ').slice(0, 300))];
  });
  return [...differing, ...open.map((v) => row(v, undefined, 'only_vyapar', 'not in RadCore')),
    ...left.filter((r) => r.date === date).map((r) => row(undefined, r, 'only_radcore', 'not in Vyapar’s export'))];
}

/** The day's rows: the figures, then the documents. */
export function compareDay(vyapar: Side, radcore: Side, date: string): Row[] {
  return [...figureRows(vyapar.figures, radcore.figures), ...documentRows(vyapar.docs, radcore.docs, date)];
}
