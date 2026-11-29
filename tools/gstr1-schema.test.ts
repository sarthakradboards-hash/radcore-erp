// RAD-163 PR 1 (M5-05; ADR-010 §10; RC-059): GSTN's own GSTR-1 schema, pinned by SHA-256 in packages/lib-gst/gstn and
// fetched into its gitignored cache (npm run gstn:fetch; never committed), checks a file with a JSON Schema validator
// (ajv, a dev dependency); and GSTN's unit codes (UQC) are the ones the schema's letters-only pattern takes. Never
// skipped: with no file, or one whose hash isn't the pin, it fails. PR 2 checks every built file here.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { buildGstr1, fileProblems, gstr1File, isUqc, UQC_CODES, type OutwardLine } from '@radcore/lib-gst';
import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';
import { pinsOf } from './gstn-fetch.ts';

const gstn = new URL('../packages/lib-gst/gstn/', import.meta.url);
const pin = pinsOf(readFileSync(new URL('README.md', gstn), 'utf8')).find((p) => p.file === 'gstr1-v5.0.schema.json');
const cached = new URL(`cache/${pin?.file ?? ''}`, gstn);
const fetched = (): string => {
  const bytes = existsSync(cached) ? readFileSync(cached) : undefined;
  if (pin === undefined || bytes === undefined || createHash('sha256').update(bytes).digest('hex') !== pin.sha256) {
    throw new Error('GSTN’s GSTR-1 schema isn’t in packages/lib-gst/gstn/cache with its pinned SHA-256: run npm run gstn:fetch');
  }
  return bytes.toString('utf8');
};
const raw = fetched();
const schema = JSON.parse(raw) as Record<string, unknown>;
// GSTN's schema isn't written for ajv's strict mode (an additionalProperties without its type), so it's read as published.
const validate = new Ajv({ strict: false, allErrors: true }).compile(schema);
const GSTIN = '27AAPFU0939F1ZV';

describe('GSTN’s GSTR-1 schema', () => {
  it('takes a file of GSTIN and period alone, and one B2B invoice; refuses a bad period, GSTIN or rate', () => {
    const b2b = [{ ctin: '29AAACR5055K1Z7', inv: [{ inum: 'INV/26-27/00001', idt: '10-11-2026', val: 11800, pos: '29', rchrg: 'N', inv_typ: 'R',
      itms: [{ num: 1, itm_det: { rt: 18, txval: 10000, iamt: 1800, csamt: 0 } }] }] }];
    expect([validate({ gstin: GSTIN, fp: '112026' }), validate({ gstin: GSTIN, fp: '112026', b2b })]).toEqual([true, true]);
    expect([validate({ gstin: GSTIN, fp: '2026-11' }), validate({ gstin: 'nonsense', fp: '112026' }),
      validate({ gstin: GSTIN, fp: '112026', b2b: [{ ...b2b[0], inv: [{ ...b2b[0]?.inv[0], itms: [{ num: 1, itm_det: { rt: 'eighteen', txval: 10000 } }] }] }] })])
      .toEqual([false, false, false]);
  });

  it('lists GSTN’s 45 units, each one the schema’s pattern takes, and knows one that isn’t', () => {
    // The HSN summary's own uqc pattern, as GSTN wrote it.
    const pattern = new RegExp(/"uqc":\s*\{[^}]*"pattern":\s*"([^"]+)"/.exec(raw)?.[1] ?? '^$');
    expect([UQC_CODES.length, UQC_CODES.every((c) => pattern.test(c)), isUqc('NOS'), isUqc('OTH'), isUqc('XYZ')]).toEqual([45, true, true, true, false]);
  });
});

// RAD-163 PR 2 (ADR-010 §3, §10): every section RadCore builds, as GSTN's file, passes GSTN's schema; and the checks before
// a file name what's wrong.
describe('GSTR-1\u2019s portal file', () => {
  const OURS = '27AAPFU0939F1ZV';
  const B2B = '29AAACR5055K1Z3';
  /** A line, in our state to a buyer with no GSTIN at 18% unless `o` says otherwise; a note's with `note`. Its own number
   * each time (RC-222: no counter shared between tests). */
  const line = (o: Partial<OutwardLine> & { id?: string; note?: string } = {}): OutwardLine => {
    const n = randomInt(1, 100_000);
    const id = o.id ?? `inv-${randomUUID()}`;
    const isNote = o.note !== undefined;
    return { documentTable: isNote ? 'credit_notes' : 'invoices', documentId: isNote ? (o.note ?? '') : id,
      documentNumber: isNote ? `CN/26-27/${String(n).padStart(5, '0')}` : `INV/26-27/${String(n).padStart(5, '0')}`, status: 'posted',
      documentDate: '2026-11-10', invoiceId: id, invoiceNumber: `INV/26-27/${id}`, invoiceDate: '2026-11-05', invoiceValue: '1180.00', buyerGstin: null,
      placeOfSupply: '27', issuerStateCode: '27', ecommerceGstin: null, late: false, hsn: '87116020', uqc: 'NOS', qty: '1', gstRate: '18.000000',
      supplyKind: 'taxable', taxable: '1000.00', cgst: '90.00', sgst: '90.00', igst: '0.00', cess: '0.00', documentValue: isNote ? '118.00' : '1180.00', ...o };
  };
  const inter = { placeOfSupply: '29', cgst: '0.00', sgst: '0.00', igst: '18000.00', taxable: '100000.00', invoiceValue: '118000.00',
    documentValue: '118000.00' } as const;
  const rows = [
    line({ id: 'b2b', buyerGstin: B2B, placeOfSupply: '29', cgst: '0.00', sgst: '0.00', igst: '180.00' }),
    line({ id: 'b2cl', ...inter }), line({ id: 'b2cs' }),
    line({ id: 'nil', gstRate: '0.000000', supplyKind: 'nil', cgst: '0.00', sgst: '0.00' }),
    line({ id: 'b2b', note: 'cn-b2b', buyerGstin: B2B, placeOfSupply: '29', taxable: '100.00', cgst: '0.00', sgst: '0.00', igst: '18.00' }),
    line({ id: 'b2cl', note: 'cn-b2cl', ...inter, taxable: '1000.00', igst: '180.00', documentValue: '1180.00' }),
  ];
  const issued = ['INV/26-27/00001', 'INV/26-27/00002', 'INV/26-27/00003'].map((documentNumber) => ({ documentType: 'Invoices for outward supply' as const,
    documentNumber, status: 'posted' })).concat([{ documentType: 'Invoices for outward supply' as const, documentNumber: 'INV/26-27/00004', status: 'cancelled' }]);
  const amended = [line({ id: 'old', buyerGstin: B2B, placeOfSupply: '29', documentDate: '2026-10-08', cgst: '0.00', sgst: '0.00', igst: '180.00' })];
  const g = buildGstr1(rows, { b2clLimit: '100000.00', hsnDigits: 6, issued, amendments: [{ invoiceId: 'old', amendmentNo: 1, oldGstin: '29AABCT1332L1ZZ',
    newGstin: B2B }], amendedLines: amended });

  it('builds b2b, b2ba, b2cl, b2cs, cdnr, cdnur, nil, hsn and doc_issue, and GSTN\u2019s schema takes it', () => {
    const file = gstr1File(g, OURS, '2026-11');
    expect(Object.keys(file)).toEqual(['gstin', 'fp', 'b2b', 'b2ba', 'b2cl', 'b2cs', 'cdnr', 'cdnur', 'nil', 'hsn', 'doc_issue']);
    expect([validate(file), validate.errors]).toEqual([true, null]);
    expect(file.doc_issue?.doc_det_new).toEqual([{ doc_num: '1', docs: [{ num: 1, from: 'INV/26-27/00001', to: 'INV/26-27/00004', totnum: 4, cancel: 1,
      net_issue: 3 }] }]);
    expect([file.fp, file.b2b?.[0]?.inv[0]?.idt, file.b2cl?.[0]?.inv[0]?.itms[0]?.itm_det]).toEqual(['112026', '10-11-2026',
      { rt: 18, txval: 100000, iamt: 18000, csamt: 0 }]);
  });

  it('names every problem before a file: a GSTIN\u2019s check digit, a unit not GSTN\u2019s, a place of supply that isn\u2019t a state', () => {
    const bad = buildGstr1([line({ id: 'x', buyerGstin: '29AAACR5055K1Z8', placeOfSupply: '96', uqc: 'PIECES' })],
      { b2clLimit: '100000.00', hsnDigits: 6, issued: [], amendments: [], amendedLines: [] });
    expect(fileProblems(bad, OURS).map((p) => p.code).toSorted()).toEqual(['gstin_check_digit', 'state_code', 'uqc_unknown']);
    expect(fileProblems(g, OURS)).toEqual([]);
  });
});
