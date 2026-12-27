import { describe, expect, it } from 'vitest';
import { previewCsv } from './settlement-preview.ts';

describe('previewCsv', () => {
  it('counts the rows and totals the net and the fee, an empty fee being none', () => {
    expect(previewCsv('Reference,Date,Net,Fee\r\nA,2026-12-01,"1,000.50",20.00\r\nB,2026-12-01,0.25,\r\n')).toEqual({ rows: 2, net: '1000.75', fee: '20.00' });
  });
  it('says nothing for a file it cannot read as one', () => {
    expect(previewCsv('reference,date\nA,2026-12-01')).toBeNull();
    expect(previewCsv('reference,net,fee\nA,12x,0')).toBeNull();
    expect(previewCsv('')).toBeNull();
  });
});
