import { describe, expect, it } from 'vitest';
import { previewCsv } from './settlement-preview.ts';

describe('previewCsv', () => {
  it('counts the rows and totals the net and the fee, an empty fee being none', () => {
    expect(previewCsv('Reference,Date,Net,Fee\r\nA,2026-12-01,"1,000.50",20.00\r\nB,2026-12-01,0.25,\r\n')).toEqual({ rows: 2, net: '1000.75', fee: '20.00' });
  });
  it('reads a BOM, CRLF lines, quoted amounts with commas and a blank last line alike', () => {
    expect(previewCsv('\uFEFFreference,date,net,fee\r\nA,2026-12-01,"12,34,567.00","1,000.00"\r\n\r\n')).toEqual({ rows: 1, net: '1234567.00', fee: '1000.00' });
    expect(previewCsv('Net,Fee,Reference\n 5.10 ,0.10,"A,B"\n')).toEqual({ rows: 1, net: '5.10', fee: '0.10' });
  });
  it('says nothing for a file it cannot read as one', () => {
    expect(previewCsv('reference,date\nA,2026-12-01')).toBeNull();
    expect(previewCsv('reference,net,fee\nA,12x,0')).toBeNull();
    expect(previewCsv('')).toBeNull();
    for (const odd of ['₹5.00', '(5.00)', '-5.00', '', '"1,2,3"', '100.005']) expect(previewCsv(`reference,net,fee\nA,${odd},0`)).toBeNull();
  });
});
