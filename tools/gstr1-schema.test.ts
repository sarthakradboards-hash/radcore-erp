// RAD-163 PR 1 (M5-05; ADR-010 §10; RC-059): GSTN's own GSTR-1 schema, pinned by SHA-256 in packages/lib-gst/gstn and
// fetched into its gitignored cache (npm run gstn:fetch; never committed), checks a file with a JSON Schema validator
// (ajv, a dev dependency); and GSTN's unit codes (UQC) are the ones the schema's letters-only pattern takes. Never
// skipped: with no file, or one whose hash isn't the pin, it fails. PR 2 checks every built file here.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isUqc, UQC_CODES } from '@radcore/lib-gst';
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
