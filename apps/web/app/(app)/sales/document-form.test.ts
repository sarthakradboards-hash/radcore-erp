import { describe, expect, it } from 'vitest';
import { dec } from '@radcore/lib-common';
import { addressAsk, rowsOf } from './document-form.tsx';

const line = (itemId: string) => ({ itemId, qty: '1', rate: '10', discountPercent: '0' });

describe('a document’s sections and notes among its lines', () => {
  it('puts each text after the item line it follows, in the order saved', () => {
    const rows = rowsOf([line('a'), line('b')], [{ afterLine: 0, kind: 'section', text: 'S' }, { afterLine: 1, kind: 'note', text: 'N1' },
      { afterLine: 1, kind: 'note', text: 'N2' }, { afterLine: 2, kind: 'note', text: 'E' }]);
    expect(rows.map((r) => (r.kind === 'item' ? r.itemId : r.text))).toEqual(['S', 'a', 'N1', 'N2', 'b', 'E']);
  });
});

describe('when a new customer’s address is asked for (Rule 46)', () => {
  it('asks at the limit by either measure, and below it only when GST may take the total over', () => {
    expect(addressAsk('invoice_value', '50000.00', dec('50000'))).toBe('needed');
    expect(addressAsk('invoice_value', '50000.00', dec('47619.05'))).toBe('maybe');
    expect(addressAsk('taxable_value', '50000.00', dec('50000'))).toBe('needed');
  });

  it('never asks below the limit when it is set on the value before tax', () => {
    expect(addressAsk('taxable_value', '50000.00', dec('49999.99'))).toBe('below');
  });
});
