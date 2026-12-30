// Test round only, never merged (RAD-277, #924): an answer for every read, built from its contract, with long names. Made-up data.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

type S = { _zod: { def: Record<string, unknown> & { type: string } }; safeParse: (v: unknown) => { success: boolean } };
type C = { method: string; path: string; output: S };
const PKGS = ['accounts', 'crm', 'gst', 'hr', 'integrations', 'ops', 'payroll', 'platform', 'purchasing', 'sales', 'service', 'stock'];
export const loadContracts = async (): Promise<C[]> => {
  const all: C[] = [];
  for (const p of PKGS) for (const v of Object.values(await import(createRequire(import.meta.url).resolve(`@radcore/lib-${p}/contract`).replace(/^([A-Z]:)/, 'file:///$1')) as Record<string, unknown>)) add(v, all);
  return all;
};
const add = (v: unknown, all: C[], deep = 0): void => {
  if (typeof v !== 'object' || v === null || deep > 1) return;
  const c = v as Partial<C>;
  if (typeof c.method === 'string' && typeof c.path === 'string' && c.output !== undefined) { if (c.method === 'GET') all.push(c as C); } else for (const inner of Object.values(v)) add(inner, all, deep + 1);
};
const NAMES = ['Shree Balaji Electricals and Hardware Trading Company Private Limited', 'Venkateswara Automobile Spares and Service Centre, Hyderabad', 'Lakshmi'];
const WORDS = ['Aluminium alloy wheel rim, twelve inch, matt black finish with fitted bearings', 'Replacement battery charger for the longer range model', 'Bolt'];
const VALUES: [RegExp, string[]][] = [
  // One value of its own kind for each field that is free text in the contract but never an item's name in the app.
  [/^(unit|uqc)$/, ['nos', 'metre', 'pcs']], [/^(base|roundOff|before)$/, ['1234567.89', '-0.49']], [/^after$/, ['-1234567.89', 'Present']], [/^batchNo$/, ['B-2627-0042', 'LOT/26/12/118']], [/^colour$/, ['Midnight blue']],
  [/^(model|modelText)$/, ['Chetak Premium 3201', 'e-Rickshaw L5 Cargo']], [/^(city|shipCity|place)$/, ['Hyderabad', 'Pune']], [/^(state|workState|placeOfSupply)$/, ['27', '36']], [/address(Line)?[12]?$/i, ['Plot 14, Industrial Estate, Phase II', '12 MG Road']],
  [/^(arn|cin|cpin)$/, ['AA2712260012345']], [/^irn$|sha256$/i, ['a'.repeat(64)]], [/^ifsc$/, ['HDFC0001234']], [/^uan$/, ['100123456789']], [/^prefix/, ['INV/26-27/']], [/^prefix$/, ['8714']],
  [/^(table|documentTable|sourceTable)$/, ['sales_invoices', 'purchase_bills', 'payments']], [/^kind$/, ['sales_invoice', 'purchase_bill', 'receipt']], [/^(ref|supplierRef|externalId)$/, ['VCH/26-27/000123', 'SUP/2627/0098']], [/^(type|department)$/, ['Casual leave', 'Service']],
  [/^role$/, ['Purchase manager']], [/^device$/, ['Chrome on Windows', 'Safari on iPhone']], [/^language$/, ['en', 'hi']], [/^template$/, ['service_job_ready']], [/^column$|Column$/, ['Withdrawal Amt.', 'Value Date']], [/^(gstRateSource|source)$/, ['Notification 1/2017 CT(R)']],
  [/^(act1961|act2025)$/, ['194Q', '393(1)']], [/^file$/, ['settlement-2026-12-28.csv']], [/^path$/, ['/offers/december']], [/^series$/, ['INV/26-27/']], [/^systemKey$/, ['trade_receivables']], [/^(who|otherSide)$/, NAMES], [/^tables$|^table$/, ['parties']],
  [/^masked$/i, ['••••••', '••••••3210']], [/url|href|src|link/i, ['/icon.svg', 'https://example.test/a']],
  [/email/i, ['balaji.electricals@example.test', 'v@example.test']], [/phone|mobile/i, ['9876543210']], [/gstin/i, ['27AAPFU0939F1ZV']], [/pan$/i, ['AAPFU0939F']], [/hsn|sac/i, ['87141090']],
  [/number|reference|code|sku|serial|chassis|invoiceNo|registration/i, ['QB/2627/000123', 'JOB-2627-00123', 'RB000123', 'AB12']],
  [/(name|party|customer|supplier|employee|by|owner|assignee|holder|title|bank|branch)$/i, NAMES], [/month|period/i, ['2026-12']],
  [/(date|day|from|to|until|due|on)$/i, ['2026-12-28']], [/at$/i, ['2026-12-28T09:30:00.000Z']], [/percent|rate$/i, ['12.50', '18']], [/qty|quantity|count|days|hours/i, ['1250', '1250.000', '12']],
  [/amount|total|balance|value|price|debit|credit|open|paid|tax/i, ['1234567.89', '1234567.8900']],
];
const ANY = [...WORDS, ...NAMES, '2026-12-28T09:30:00.000Z', '2026-12-28', '2026-12', '1234567.89', '1250.000', '1250', '18', '27', '09:30', 'AAPFU0939F', '27AAPFU0939F1ZV', '9876543210', '411001', '87141090', 'invoice', 'a1b2c3', 'https://example.test/a', 'QB/2627/000123', 'a'.repeat(64), '5', 'A', 'NOS', 'sales:read', ''];
let turn = 0;
/** A value `schema` accepts. `i` is the row, so neighbours differ. */
export function fake(schema: S, key = '', i = 0, depth = 0): unknown {
  const d = schema._zod.def, down = (s: unknown, k = key, n = i) => fake(s as S, k, n, depth + 1);
  switch (d.type) {
    case 'object': return Object.fromEntries(Object.entries(d['shape'] as object).map(([k, s]) => [k, k === 'next' && (s as S).safeParse(null).success ? null : down(s, k)]));
    case 'array': return depth > 14 || (d['element'] as S)._zod.def.type === 'never' ? [] : Array.from({ length: key === 'items' || depth <= 1 ? 3 : 2 }, (_, n) => down(d['element'], key.replace(/s$/, ''), n));
    case 'tuple': return (d['items'] as unknown[]).map((s) => down(s));
    case 'record': if ((d['keyType'] as S)._zod.def.type === 'enum') return Object.fromEntries(Object.values((d['keyType'] as S)._zod.def['entries'] as object).map((k, n) => [k, down(d['valueType'], String(k), n)]));
      return Object.fromEntries([[down(d['keyType'], 'key'), down(d['valueType'])]]);
    case 'nullable': case 'optional': return depth > 14 ? (d.type === 'nullable' ? null : undefined) : down(d['innerType']);
    case 'default': case 'prefault': case 'readonly': case 'catch': case 'nonoptional': return down(d['innerType']);
    case 'pipe': return down(d['out'] !== undefined && (d['out'] as S)._zod.def.type !== 'transform' ? d['out'] : d['in']);
    case 'lazy': return down((d['getter'] as () => unknown)());
    case 'intersection': return { ...(down(d['left']) as object), ...(down(d['right']) as object) };
    case 'union': return down((d['options'] as unknown[])[i % (d['options'] as unknown[]).length]);
    case 'enum': { const e = Object.values(d['entries'] as object); return e[i % e.length]; }
    case 'literal': return (d['values'] as unknown[])[0];
    case 'boolean': return i % 2 === 0;
    case 'null': return null;
    case 'undefined': case 'void': return undefined;
    case 'number': case 'int': case 'bigint': return [12, 1, 3, 0, 2026, 5000].map((n, _, a) => a[(a.indexOf(n) + i) % 2 === 0 ? a.indexOf(n) : a.indexOf(n)]!).find((n) => schema.safeParse(n).success) ?? 1;
    case 'string': {
      if (d['format'] === 'uuid' || d['format'] === 'guid') return `e2e0e2e0-0000-4000-8000-${String(++turn).padStart(12, '0')}`;
      const own = VALUES.find(([k]) => k.test(key))?.[1] ?? WORDS, near = own.slice(i % own.length).concat(own);
      return [...near, ...ANY, randomUUID()].find((v) => schema.safeParse(v).success) ?? 'x';
    }
    default: return null;
  }
}
/** The contract a read's address belongs to: a fixed path before one with a parameter. */
export const contractFor = (all: C[], path: string): C | undefined => all.filter((c) => new RegExp(`^${c.path.replace(/:\w+/g, '[^/]+')}$`).test(path)).sort((a, b) => (a.path.match(/:/g)?.length ?? 0) - (b.path.match(/:/g)?.length ?? 0))[0];
