import { describe, expect, it } from 'vitest';
import { auditValue, columnName, tableName } from './words.ts';

describe('the audit trail\u2019s words', () => {
  it('names a table and a column, written or made readable', () => {
    expect([tableName('purchase_bills'), tableName('gst_filed_lock'), tableName('pt_slabs'), tableName('holidays'), tableName('statuses')])
      .toEqual(['Purchase bill', 'GST filed lock', 'PT slab', 'Holiday', 'Status']);
    expect([columnName('party_id'), columnName('cancel_entry_id'), columnName('posted_at'), columnName('id')])
      .toEqual(['Party', 'Cancel entry', 'Posted at', 'ID']);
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
    expect([say('notes', null), say('notes', ''), say('notes', undefined), say('detail', { a: 1 })]).toEqual(['blank', 'blank', 'blank', '{"a":1}']);
  });
});

it('says a redacted value as "Hidden", and address columns as the forms do (RAD-277)', () => {
  expect([auditValue('parties', 'phone', '[redacted]'), columnName('ship_address_line1')]).toEqual(['Hidden', 'Shipping address']);
});
