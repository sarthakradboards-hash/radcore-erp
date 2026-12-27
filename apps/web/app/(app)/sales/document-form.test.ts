import { describe, expect, it } from 'vitest';
import { rowsOf } from './document-form.tsx';

const line = (itemId: string) => ({ itemId, qty: '1', rate: '10', discountPercent: '0' });

describe('a document’s sections and notes among its lines', () => {
  it('puts each text after the item line it follows, in the order saved', () => {
    const rows = rowsOf([line('a'), line('b')], [{ afterLine: 0, kind: 'section', text: 'S' }, { afterLine: 1, kind: 'note', text: 'N1' },
      { afterLine: 1, kind: 'note', text: 'N2' }, { afterLine: 2, kind: 'note', text: 'E' }]);
    expect(rows.map((r) => (r.kind === 'item' ? r.itemId : r.text))).toEqual(['S', 'a', 'N1', 'N2', 'b', 'E']);
  });
});
