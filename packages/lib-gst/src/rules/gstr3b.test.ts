// RAD-155's GSTR-3B boxes (ADR-010 §6, §15's M5-06 tests, CA-13), without a database: rows as the views answer them.
import { randomUUID } from 'node:crypto';
import { roundMoney } from '@radcore/lib-common';
import { describe, expect, it } from 'vitest';
import type { OutwardLine } from './gstr1.ts';
import { buildGstr3b, type InwardLine } from './gstr3b.ts';

const m = roundMoney;
const nil = { igst: m('0'), cgst: m('0'), sgst: m('0'), cess: m('0') };
const heads = (igst: string, cgst: string, sgst: string) => ({ igst: m(igst), cgst: m(cgst), sgst: m(sgst), cess: m('0') });
/** A bill line from a regular supplier in our state, 1,000.00 at 18%, its credit claimed, unless `o` says otherwise. */
function bought(o: Partial<InwardLine> = {}): InwardLine {
  return {
    documentTable: 'purchase_bills', documentId: randomUUID(), lineId: randomUUID(), documentDate: '2026-11-10', sign: 1, supplierInvoiceDate: '2026-11-05',
    registered: true, composition: false, overseas: false, intraState: true, gstRate: '18.000000', taxable: '1000.00', cgst: '90.00', sgst: '90.00',
    igst: '0.00', rcmCgst: null, rcmSgst: null, rcmIgst: null, creditCgst: '90.00', creditSgst: '90.00', creditIgst: '0.00', creditReason: null, ...o,
  };
}
/** An invoice line to an unregistered buyer in our state, 10,000.00 at 18%. */
function sold(o: Partial<OutwardLine> = {}): OutwardLine {
  const id = randomUUID();
  return {
    documentTable: 'invoices', documentId: id, documentNumber: 'INV/1', status: 'posted', documentDate: '2026-11-10', invoiceId: id, invoiceNumber: 'INV/1',
    invoiceDate: '2026-11-10', invoiceValue: '11800.00', buyerGstin: null, placeOfSupply: '27', issuerStateCode: '27', ecommerceGstin: null, late: false,
    hsn: '87116020', uqc: 'NOS', qty: '1', gstRate: '18.000000', supplyKind: 'taxable', taxable: '10000.00', cgst: '900.00', sgst: '900.00', igst: '0.00',
    cess: '0.00', documentValue: '11800.00', ...o,
  };
}
const build = (out: OutwardLine[], inn: InwardLine[]) => buildGstr3b(out, inn, { broughtForward: nil });

describe('buildGstr3b', () => {
  it('puts F31’s freight in 3.1(d) (10,000.00 and 500.00) and 4(A)(3), and pays its tax in cash only', () => {
    const freight = bought({ registered: false, gstRate: '5.000000', taxable: '10000.00', cgst: '0.00', sgst: '0.00', rcmCgst: '250.00', rcmSgst: '250.00',
      rcmIgst: '0.00', creditCgst: '250.00', creditSgst: '250.00' });
    const g = build([], [freight]);
    expect([g.t31.d, g.t4.a3, g.t4.a5]).toEqual([{ taxable: '10000.00', igst: '0.00', cgst: '250.00', sgst: '250.00', cess: '0.00' }, heads('0', '250', '250'), nil]);
    expect([g.t61.cash, g.t61.carried]).toEqual([heads('0', '250', '250'), heads('0', '250', '250')]);
  });

  // RAD-153's test, moved here (ADR-010 §15's M5-03): an overseas supplier's expense is IGST reverse charge in 4(A)(2).
  it('puts an overseas supplier’s advertising in 3.1(d) and 4(A)(2) as IGST, never 4(A)(3)', () => {
    const ads = bought({ documentTable: 'expenses', registered: false, overseas: true, intraState: false, taxable: '10000.00', cgst: '0.00', sgst: '0.00',
      rcmCgst: '0.00', rcmSgst: '0.00', rcmIgst: '1800.00', creditCgst: '0.00', creditSgst: '0.00', creditIgst: '1800.00' });
    const g = build([], [ads]);
    expect([g.t31.d.igst, g.t4.a2, g.t4.a3]).toEqual(['1800.00', heads('1800', '0', '0'), nil]);
  });

  it('lands each reason in its box: blocked in 4(A)(5) and 4(B)(1), state and time_barred in 4(D)(2), composition in 5, unregistered nowhere', () => {
    const none = { creditCgst: '0.00', creditSgst: '0.00', creditIgst: '0.00' };
    const g = build([], [bought(), bought({ ...none, creditReason: 'blocked' }), bought({ ...none, creditReason: 'state' }),
      bought({ ...none, creditReason: 'time_barred' }), bought({ ...none, creditReason: 'supplier_kind', composition: true }),
      bought({ ...none, creditReason: 'supplier_kind', registered: false })]);
    expect([g.t4.a5, g.t4.b1, g.t4.c, g.t4.d2]).toEqual([heads('0', '180', '180'), heads('0', '90', '90'), heads('0', '90', '90'), heads('0', '180', '180')]);
    expect(g.t5).toEqual({ inter: '0.00', intra: '1000.00' });
  });

  // RAD-267: an unregistered supplier's bill carries no GST, so its 0% mustn't put it in Table 5.
  it('puts 0% lines from registered suppliers in 5, an unregistered supplier’s nowhere', () => {
    const zero = { gstRate: '0.000000', cgst: '0.00', sgst: '0.00', creditCgst: '0.00', creditSgst: '0.00' };
    const g = build([], [bought(zero), bought({ ...zero, composition: true }), bought({ ...zero, registered: false }),
      bought({ ...zero, registered: false, intraState: false })]);
    expect(g.t5).toEqual({ inter: '0.00', intra: '2000.00' });
  });

  it('lowers 4(A)(5) by a supplier return in its own month, and by an earlier bill cancelled this month', () => {
    const g = build([], [bought(), bought({ documentTable: 'supplier_returns', sign: -1, taxable: '200.00', cgst: '18.00', sgst: '18.00', creditCgst: '18.00',
      creditSgst: '18.00' }), bought({ sign: -1, documentDate: '2026-11-20', supplierInvoiceDate: '2026-10-02' })]);
    expect(g.t4.a5).toEqual(heads('0', '-18', '-18'));
  });

  it('works 3.1 and 3.2 from the month’s sales, net of notes, and sets off against the month’s credit', () => {
    const inter = sold({ placeOfSupply: '29', cgst: '0.00', sgst: '0.00', igst: '1800.00' });
    const note = sold({ documentTable: 'credit_notes', taxable: '1000.00', cgst: '90.00', sgst: '90.00' });
    const zero = sold({ gstRate: '0.000000', supplyKind: 'exempt', taxable: '500.00', cgst: '0.00', sgst: '0.00' });
    const g = build([sold(), inter, note, zero, sold({ buyerGstin: '29AAPFU0939F1ZV', placeOfSupply: '29', cgst: '0.00', sgst: '0.00', igst: '1800.00' })],
      [bought()]);
    expect(g.t31.a).toEqual({ taxable: '29000.00', igst: '3600.00', cgst: '810.00', sgst: '810.00', cess: '0.00' });
    expect([g.t31.c.taxable, g.t32]).toEqual(['500.00', [{ placeOfSupply: '29', taxable: '10000.00', igst: '1800.00' }]]);
    expect([g.t61.cash, g.t61.carried]).toEqual([heads('3600', '720', '720'), nil]);
  });

  // auditor-2 on #483: notes beyond the month's sales leave a negative head, which pays nothing, rather than negative cash.
  it('never pays negative cash: a head with more notes than sales owes 0', () => {
    const g = build([sold({ documentTable: 'credit_notes', taxable: '1000.00', cgst: '90.00', sgst: '90.00' })], []);
    expect([g.t31.a.cgst, g.t61.cash]).toEqual(['-90.00', nil]);
  });

  // RAD-155 PR 3b (ADR-010 §6): a person's reversal lowers 4(C); a reclaim adds back to what the set-off may use.
  it('takes 4(B)(2) off 4(C), and adds 4(D)(1) and the credit brought forward to what 6.1 may use', () => {
    const g = buildGstr3b([], [bought()], { broughtForward: heads('0', '10', '10'), reversed: heads('0', '30', '0'), reclaimed: heads('0', '0', '5') });
    expect([g.t4.b2, g.t4.c, g.t4.d1, g.t61.creditAvailable]).toEqual([heads('0', '30', '0'), heads('0', '60', '90'), heads('0', '0', '5'),
      heads('0', '70', '105')]);
  });

  // e2e-2 on RAD-169 (the architect on RAD-155, GSTN's 3B advisory of December 2020, para 9): where 4(C) plus 4(D)(1)
  // is below 0, its size is added to that head's tax payable and the credit is the brought-forward alone, which any
  // head may use in §7's order; nothing negative is carried.
  it('adds a reversal beyond the month’s credit to the tax payable: in cash with none brought forward, by credit with some', () => {
    const none = buildGstr3b([], [], { broughtForward: nil, reversed: heads('0', '25', '25') });
    expect([none.t61.liability, none.t61.creditAvailable, none.t61.cash, none.t61.carried]).toEqual([heads('0', '25', '25'), nil, heads('0', '25', '25'), nil]);
    // 100.00 IGST brought forward pays both (IGST credit against CGST, then SGST) and 50.00 is carried.
    const covered = buildGstr3b([], [], { broughtForward: heads('100', '0', '0'), reversed: heads('0', '25', '25') });
    expect([covered.t61.liability, covered.t61.creditAvailable, covered.t61.paid.igst, covered.t61.cash, covered.t61.carried])
      .toEqual([heads('0', '25', '25'), heads('100', '0', '0'), heads('0', '25', '25'), nil, heads('50', '0', '0')]);
  });
});
