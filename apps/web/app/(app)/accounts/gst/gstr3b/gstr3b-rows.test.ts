import { dec, roundMoney } from '@radcore/lib-common';
import { expect, it } from 'vitest';
import { paymentRows } from './gstr3b-rows.ts';

const m = (x: string) => roundMoney(dec(x));
const heads = (igst: string, cgst = '0', sgst = '0', cess = '0') => ({ igst: m(igst), cgst: m(cgst), sgst: m(sgst), cess: m(cess) });

it('reads paid as credit head first, so IGST credit used on CGST sits on the CGST row', () => {
  const rows = paymentRows({
    liability: heads('0.00', '90.00'), reverseCharge: heads('0.00', '5.00'), creditAvailable: heads('100.00'),
    paid: { igst: heads('0.00', '60.00'), cgst: heads('0.00'), sgst: heads('0.00'), cess: heads('0.00') },
    cash: heads('0.00', '35.00'), carried: heads('40.00'),
  });
  expect(rows[1]).toEqual({ head: 'cgst', amounts: ['90.00', '60.00', '0.00', '0.00', '0.00', '5.00', '35.00'] });
  expect(rows[0]?.amounts[1]).toBe('0.00');
});
