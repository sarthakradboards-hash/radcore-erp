// RAD-139's input-credit rule (ADR-009 §2, F28), without a database.
import { roundMoney } from '@radcore/lib-common';
import { describe, expect, it } from 'vitest';
import { inputCredit, supplierKind, type SupplierKind } from './credit.ts';

const m = roundMoney;
const intra = { cgst: m('120'), sgst: m('120'), igst: m('0') };
const inter = { cgst: m('0'), sgst: m('0'), igst: m('360') };
const regular: SupplierKind[] = ['regular'];
/** Booked in time: November 2026 for an invoice of the same month. */
const DATES = { on: '2026-11-10', invoiceDate: '2026-11-02' };
const none = (reason: string) => ({ cgst: '0.00', sgst: '0.00', igst: '0.00', reason });

describe('supplierKind', () => {
  it('reads unregistered from no GSTIN, then composition, else regular', () => {
    expect(supplierKind({ gstin: null, composition: true })).toBe('unregistered');
    expect(supplierKind({ gstin: '27AAAAA0000A1Z5', composition: true })).toBe('composition');
    expect(supplierKind({ gstin: '27AAAAA0000A1Z5', composition: false })).toBe('regular');
  });
});

describe('inputCredit', () => {
  it('passes over the supplier’s kind on a reverse-charge line, but not a blocked category (ADR-010 §4)', () => {
    expect(inputCredit({ ...DATES, tax: intra, kind: 'unregistered', creditFrom: regular, blocked: false, intraState: true, reverseCharge: true }))
      .toEqual({ ...intra, reason: null });
    expect(inputCredit({ ...DATES, tax: intra, kind: 'unregistered', creditFrom: regular, blocked: true, intraState: true, reverseCharge: true }))
      .toEqual(none('blocked'));
  });
  it('claims every head from a regular supplier whose heads fit its state', () => {
    expect(inputCredit({ ...DATES, tax: intra, kind: 'regular', creditFrom: regular, blocked: false, intraState: true }))
      .toEqual({ ...intra, reason: null });
    expect(inputCredit({ ...DATES, tax: inter, kind: 'regular', creditFrom: regular, blocked: false, intraState: false }))
      .toEqual({ ...inter, reason: null });
  });
  it('claims nothing from a kind not in gst.credit_from, and does once it is added', () => {
    expect(inputCredit({ ...DATES, tax: intra, kind: 'composition', creditFrom: regular, blocked: false, intraState: true })).toEqual(none('supplier_kind'));
    expect(inputCredit({ ...DATES, tax: intra, kind: 'unregistered', creditFrom: regular, blocked: false, intraState: true })).toEqual(none('supplier_kind'));
    expect(inputCredit({ ...DATES, tax: intra, kind: 'composition', creditFrom: ['regular', 'composition'], blocked: false, intraState: true }))
      .toEqual({ ...intra, reason: null });
  });
  it('claims nothing on a blocked line', () => {
    expect(inputCredit({ ...DATES, tax: intra, kind: 'regular', creditFrom: regular, blocked: true, intraState: true })).toEqual(none('blocked'));
  });
  it('claims nothing where a head doesn’t fit the state: an out-of-state hotel’s CGST and SGST (F28), or IGST within it', () => {
    expect(inputCredit({ ...DATES, tax: intra, kind: 'regular', creditFrom: regular, blocked: false, intraState: false })).toEqual(none('state'));
    expect(inputCredit({ ...DATES, tax: inter, kind: 'regular', creditFrom: regular, blocked: false, intraState: true })).toEqual(none('state'));
    expect(inputCredit({ ...DATES, tax: { ...inter, cgst: m('0'), sgst: m('1') }, kind: 'regular', creditFrom: regular, blocked: false, intraState: false }))
      .toEqual(none('state'));
  });
  it('a 0% line claims its nothing, with no reason', () => {
    const zero = { cgst: m('0'), sgst: m('0'), igst: m('0') };
    expect(inputCredit({ ...DATES, tax: zero, kind: 'regular', creditFrom: regular, blocked: false, intraState: false })).toEqual({ ...zero, reason: null });
  });
  it('claims nothing booked after 31 October following the invoice’s financial year: 16(4)’s time_barred (ADR-010 §10, CA-12)', () => {
    // An invoice of FY 2025-26 (31 March 2026): booked by 31 October 2026 it claims; on 10 November it lands in a 3B filed late.
    const at = (on: string, invoiceDate: string) => inputCredit({ tax: intra, kind: 'regular', creditFrom: regular, blocked: false, intraState: true, on,
      invoiceDate });
    expect([at('2026-10-31', '2026-03-31'), at('2026-11-10', '2026-03-31'), at('2026-11-10', '2026-04-01')])
      .toEqual([{ ...intra, reason: null }, none('time_barred'), { ...intra, reason: null }]);
    // Blocked comes first: it's never claimable at all, so it lands in 4(B)(1), not 4(D)(2).
    expect(inputCredit({ tax: intra, kind: 'regular', creditFrom: regular, blocked: true, intraState: true, on: '2026-11-10', invoiceDate: '2026-03-31' }))
      .toEqual(none('blocked'));
  });
});
