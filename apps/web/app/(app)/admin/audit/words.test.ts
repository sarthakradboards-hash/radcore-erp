import { describe, expect, it } from 'vitest';
import { aKind, recordHref, repeats, recordKey, saysLittle, auditValue, columnName, tableName } from './words.ts';

describe('the audit trail\u2019s words', () => {
  it('names a table and a column, written or made readable', () => {
    expect([tableName('purchase_bills'), tableName('gst_filed_lock'), tableName('pt_slabs'), tableName('holidays'), tableName('statuses')])
      .toEqual(['Purchase bill', 'GST filed lock', 'PT slab', 'Holiday', 'Status']);
    expect([columnName('party_id'), columnName('cancel_entry_id'), columnName('posted_at'), columnName('id')])
      .toEqual(['Party', 'Cancel entry', 'Posted at', 'ID']);
  });

  it('says a set-up row\u2019s codes in words, and leaves an id out', () => {
    expect([recordKey('posting_rules', 'tds,statutory_payment'), recordKey('allocatable_documents', 'opening_bills'),
      recordKey('settings', 'approvals.limit'), recordKey('items', '00000000-0000-4000-8000-000000000000')])
      .toEqual(['TDS, Statutory payment', 'Opening bill', 'approvals.limit', '']);
  });

  it('puts values that say something before hidden ones and blanks', () => {
    expect([null, '[redacted]', 'Asha', '', 0, false].toSorted((a, b) => saysLittle(a) - saysLittle(b))).toEqual(['Asha', 0, false, '[redacted]', null, '']);
  });

  it('keeps a mask as a mask, so the kit says "Hidden", never its JSON (e2e on #230)', () => {
    expect(auditValue('items', 'purchase_price', { masked: '\u2022\u2022\u2022\u2022\u2022\u2022' })).toEqual({ masked: '\u2022\u2022\u2022\u2022\u2022\u2022' });
    expect(auditValue('parties', 'phone', { masked: '\u2022\u2022\u2022\u2022\u2022\u20223210' })).toEqual({ masked: '\u2022\u2022\u2022\u2022\u2022\u20223210' });
  });

  it('writes rupees, prices, percentages, dates and statuses as elsewhere, and an empty value as blank', () => {
    const say = (column: string, v: unknown, table = 'purchase_bills') => auditValue(table, column, v);
    expect([say('total', 125000.5), say('purchase_price', 1250.5), say('rate', 18, 'gst_rates'), say('rate', 62000, 'invoice_lines'),
      say('qty', 2.5), say('value', 30, 'settings')]).toEqual(['\u20b91,25,000.50', '\u20b91,250.50', '18%', '\u20b962,000.00', '2.5', '30']);
    expect([say('business_date', '2026-11-07'), say('posted_at', '2026-11-07T10:00:00.123456+00:00'), say('status', 'pending_approval'),
      say('notes', 'pending_approval'), say('active', false)])
      .toEqual(['07-11-2026', '07-11-2026 15:30', 'Pending approval', 'pending_approval', 'No']);
    expect([say('notes', null), say('notes', ''), say('notes', undefined), say('detail', { a: 1 })]).toEqual(['blank', 'blank', 'blank', 'A: 1']);
    expect(say('picks', [{ batchId: '00000000-0000-4000-8000-000000000001', qty: 2 }, { qty: 1, note: null }]))
      .toBe('Batch: a record, Quantity: 2; Quantity: 1, Note: blank');
  });
});

it('writes a foreign rate with no rupee sign (D-001)', () => {
  expect(auditValue('purchase_order_lines', 'foreign_rate', 12.5)).toBe('12.50');
});

it('says a redacted value as "Hidden", not the stored word (RAD-277)', () => {
  expect([auditValue('parties', 'phone', '[redacted]'), columnName('ship_address_line1')]).toEqual(['Hidden', 'Shipping address']);
});

it('says the kind of a record it may not name, and links only the kinds with a page (RAD-277)', () => {
  expect(['invoices', 'purchase_bills', 'items', 'hsn_codes', 'users', 'units'].map(aKind))
    .toEqual(['an invoice', 'a purchase bill', 'an item', 'an HSN code', 'a user', 'a unit']);
  expect([recordHref('invoices', 'x'), recordHref('gst_rates', 'x'), recordHref('constructor', 'x')]).toEqual(['/sales/invoices/x', null, null]);
});

it('words codes only where a column is known to hold them, and keeps every price\u2019s comma', () => {
  expect([auditValue('jobs', 'outcome', 'not_repaired'), auditValue('', 'how', 'reset'), auditValue('', 'reason', 'second_factor'),
    auditValue('items', 'reason', 'second_factor')]).toEqual(['Not repaired', 'Reset', 'Second factor', 'second_factor']);
  expect([auditValue('items', 'purchase_price', 1024.1), columnName('fileId')]).toEqual(['₹1,024.10', 'File ID']);
});

it('leaves out a matching form only beside the column it is made from (RAD-277)', () => {
  expect([repeats('sku_key', { sku: 1 }), repeats('batch_key', { batch_no: 1 }), repeats('sku_key', {}), repeats('store_key', { name: 1 }),
    repeats('sku', { sku: 1 }), repeats('unitless_location_id', { location_id: 1 })]).toEqual([true, true, false, false, false, true]);
});

it('says a stored month in words, and leaves other text alone (RAD-277)', () => {
  expect([auditValue('settings', 'value', '2026-10'), auditValue('payroll_months', 'month', '2026-10'),
    auditValue('purchase_bills', 'supplier_invoice_number', '2026-10')]).toEqual(['October 2026', 'October 2026', '2026-10']);
});

it('words codes by the column’s ending, and a table’s name as its kind (RAD-277)', () => {
  expect([auditValue('journal_entries', 'entry_kind', 'statutory_payment'), auditValue('accounts', 'system_key', 'card_fees'),
    auditValue('payment_allocations', 'document_table', 'opening_payments'), auditValue('items', 'notes', 'card_fees')])
    .toEqual(['Statutory payment', 'Card fees', 'Opening payment', 'card_fees']);
});
