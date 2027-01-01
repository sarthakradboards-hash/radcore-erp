import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Gstr1Tables } from './gstr1-tables.tsx';

it('repeats an invoice’s number on its second rate, for the card only (RAD-278)', () => {
  const rate = (r: string) => ({ rate: r, taxable: '100.00', igst: '0.00', cgst: '9.00', sgst: '9.00', cess: '0.00' });
  const doc = { number: 'INV/1', date: '2026-12-01', value: '236.00', placeOfSupply: '27', buyerGstin: '27ABCDE1234F1Z5', items: [rate('5'), rate('18')] };
  const html = renderToStaticMarkup(<Gstr1Tables r={{ table4a: [doc], table4c: [], table5: [], table7: [], table8: [], table9b: { cdnr: [], cdnur: [] },
    table12: [], table13: [], table14: [] } as never} />);
  expect(html.match(/INV\/1/g)).toHaveLength(2);
  expect(html).toContain('<span class="kit-cards-only">INV/1</span>');
});
