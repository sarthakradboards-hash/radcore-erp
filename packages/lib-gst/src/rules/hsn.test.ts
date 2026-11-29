// The HSN summary's roll-up (RAD-160): by part, the HSN's first digits, unit and rate, net of credit notes.
import { describe, expect, it } from 'vitest';
import { hsnSummary, type HsnSum } from './hsn.ts';

const sum = (o: Partial<HsnSum>): HsnSum => ({ b2b: false, documentTable: 'invoices', hsn: '87116020', uqc: 'NOS', gstRate: '5.000000', qty: '1',
  taxable: '1000.00', igst: '0.00', cgst: '25.00', sgst: '25.00', cess: '0.00', ...o });

describe('the HSN summary', () => {
  it('groups by part, the HSN’s first digits, unit and rate, and takes credit notes off', () => {
    const sums = [sum({}), sum({ hsn: '87116090', qty: '2', taxable: '2000.00', cgst: '50.00', sgst: '50.00' }),
      sum({ documentTable: 'credit_notes', qty: '0', taxable: '100.00', cgst: '2.50', sgst: '2.50' }),
      sum({ b2b: true, igst: '50.00', cgst: '0.00', sgst: '0.00' }), sum({ hsn: '87149990', gstRate: '18.000000', taxable: '500.00', cgst: '45.00', sgst: '45.00' })];
    // At 8 digits each HSN is its own; at 4 the two 8711 codes are one row, the note taken off it (a value note, no quantity).
    expect(hsnSummary(sums, 8).rows.map((r) => [r.part, r.hsn, r.rate, r.qty, r.taxable])).toEqual([
      ['b2b', '87116020', '5.000000', '1', '1000.00'], ['b2c', '87116020', '5.000000', '1', '900.00'], ['b2c', '87116090', '5.000000', '2', '2000.00'],
      ['b2c', '87149990', '18.000000', '1', '500.00']]);
    const four = hsnSummary(sums, 4);
    expect(four.rows.map((r) => [r.part, r.hsn, r.qty, r.taxable, r.cgst])).toEqual([['b2b', '8711', '1', '1000.00', '0.00'],
      ['b2c', '8711', '3', '2900.00', '72.50'], ['b2c', '8714', '1', '500.00', '45.00']]);
    expect(four.totals).toEqual({ taxable: '4400.00', igst: '50.00', cgst: '117.50', sgst: '117.50', cess: '0.00' });
  });
});
