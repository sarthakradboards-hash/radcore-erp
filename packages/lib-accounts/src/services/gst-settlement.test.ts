// RAD-164's settlement entry (ADR-010 §8, F30, F31), without a database: the lines a filed 3B's 6.1 books.
import { dec, roundMoney } from '@radcore/lib-common';
import { buildGstr3b } from '@radcore/lib-gst';
import { describe, expect, it } from 'vitest';
import { settlementLines, type Heads } from './gst-settlement.ts';

const h = (igst: string, cgst: string, sgst: string): Heads => ({ igst: roundMoney(igst), cgst: roundMoney(cgst), sgst: roundMoney(sgst), cess: roundMoney('0') });
const nil = h('0', '0', '0');
const paid = (p: Partial<Record<'igst' | 'cgst' | 'sgst' | 'cess', Heads>>) => ({ igst: nil, cgst: nil, sgst: nil, cess: nil, ...p });
const shown = (lines: ReturnType<typeof settlementLines>) => lines.map((l) => `${(l.account as { system: string }).system} ${l.debit ?? '-'} ${l.credit ?? '-'}`);

describe('settlementLines', () => {
  it('books F30: Dr Output 10,000.00 / 6,000.00 / 6,000.00, Cr Input 12,000.00 / 2,000.00 / 1,000.00, Cr GST Cash Ledger 7,000.00', () => {
    const t61 = { liability: h('10000', '6000', '6000'), reverseCharge: nil, creditAvailable: h('12000', '2000', '1000'),
      paid: paid({ igst: h('10000', '2000', '0'), cgst: h('0', '2000', '0'), sgst: h('0', '0', '1000') }), cash: h('0', '2000', '5000'), carried: nil };
    expect(shown(settlementLines({ t4: { a2: nil, a3: nil, b2: nil, c: nil, d1: nil } as never, t61 } as never, nil, nil))).toEqual([
      'output_igst 10000.00 -', 'output_cgst 6000.00 -', 'output_sgst 6000.00 -', 'input_igst - 12000.00', 'input_cgst - 2000.00', 'input_sgst - 1000.00',
      'gst_cash_ledger - 7000.00']);
  });

  // F31's settlement (RAD-153's piece, moved here): the RCM tax paid in cash, and its pending credit moved to Input GST.
  it('books F31’s settlement: Dr RCM Payable 250.00 each, Cr GST Cash Ledger 500.00; Dr Input 250.00 each, Cr RCM Credit Pending 500.00', () => {
    const t61 = { liability: nil, reverseCharge: h('0', '250', '250'), creditAvailable: h('0', '250', '250'), paid: paid({}), cash: h('0', '250', '250'),
      carried: h('0', '250', '250') };
    expect(shown(settlementLines({ t4: { a2: nil, a3: h('0', '250', '250'), b2: nil, c: h('0', '250', '250'), d1: nil } as never, t61 } as never, nil, nil))).toEqual([
      'rcm_cgst 250.00 -', 'rcm_sgst 250.00 -', 'input_cgst 250.00 -', 'input_sgst 250.00 -', 'rcm_credit_pending - 500.00', 'gst_cash_ledger - 500.00']);
  });

  it('posts a 4(B)(2) reversal Dr ITC Reversed, Cr Input; and a 4(D)(1) reclaim the reverse (ADR-010 §6)', () => {
    const t61 = { liability: nil, reverseCharge: nil, creditAvailable: nil, paid: paid({}), cash: nil, carried: nil };
    expect(shown(settlementLines({ t4: { a2: nil, a3: nil, b2: h('0', '40', '40'), c: nil, d1: h('15', '0', '0') } as never, t61 } as never, nil, nil))).toEqual([
      'input_cgst - 40.00', 'input_sgst - 40.00', 'itc_reversed 80.00 -', 'input_igst 15.00 -', 'itc_reversed - 15.00']);
  });

  // e2e-2 on RAD-169 (the architect on RAD-155): 25.00 CGST and SGST reversed with no credit is tax payable, paid in
  // cash: Dr ITC Reversed, Cr GST Cash Ledger, Input GST netting to 0; with 100.00 CGST brought forward, the CGST credit
  // pays it and the cash is the SGST only. Each entry balances.
  it('books a reversal beyond the month’s credit as tax payable, paid in cash or by credit brought forward', () => {
    const side = (lines: ReturnType<typeof settlementLines>, k: 'debit' | 'credit') => lines.reduce((s, l) => s.plus(dec(l[k] ?? '0')), dec('0')).toFixed(2);
    const none = settlementLines(buildGstr3b([], [], { broughtForward: nil, reversed: h('0', '25', '25') }), nil, nil);
    expect(shown(none)).toEqual(['input_cgst 25.00 -', 'input_sgst 25.00 -', 'input_cgst - 25.00', 'input_sgst - 25.00', 'itc_reversed 50.00 -',
      'gst_cash_ledger - 50.00']);
    const covered = settlementLines(buildGstr3b([], [], { broughtForward: h('0', '100', '0'), reversed: h('0', '25', '25') }), nil, nil);
    expect(shown(covered)).toEqual(['input_cgst 25.00 -', 'input_sgst 25.00 -', 'input_cgst - 25.00', 'input_cgst - 25.00', 'input_sgst - 25.00',
      'itc_reversed 50.00 -', 'gst_cash_ledger - 25.00']);
    expect([side(none, 'debit'), side(covered, 'debit')]).toEqual([side(none, 'credit'), side(covered, 'credit')]);
  });

  it('pays interest and late fee from the cash ledger: Dr GST Interest, Dr GST Late Fee, and the cash grows by both', () => {
    const t61 = { liability: nil, reverseCharge: nil, creditAvailable: nil, paid: paid({}), cash: nil, carried: nil };
    expect(shown(settlementLines({ t4: { a2: nil, a3: nil, b2: nil, c: nil, d1: nil } as never, t61 } as never, h('0', '30', '30'), h('0', '25', '25')))).toEqual([
      'gst_interest 60.00 -', 'gst_late_fee 50.00 -', 'gst_cash_ledger - 110.00']);
  });
});
