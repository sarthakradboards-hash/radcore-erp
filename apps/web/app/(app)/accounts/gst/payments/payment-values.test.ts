import { cancelGstPayment, recordGstPayment } from '@radcore/lib-accounts/contract';
import { expect, it } from 'vitest';
import { CANCEL_MESSAGES, newPayment, PAYMENT_MESSAGES, paymentSchema } from './payment-values.ts';

const filled = { ...newPayment(), cpin: '26110700000001', cin: '26110700000001sbin', accountId: '01890a5d-ac96-774b-bcce-b302099a8057' };
const problems = (v: unknown) => paymentSchema.safeParse(v).error?.issues.map((i) => i.path.join('.')) ?? [];

it('sends a blank head as 0 and the CIN in capitals', () => {
  expect(paymentSchema.parse({ ...filled, cgst: '90', sgst: '90.00' })).toMatchObject(
    { cin: '26110700000001SBIN', igst: '0', cgst: '90', sgst: '90.00', cess: '0' });
});

it('refuses a challan with nothing under any head, and words a bad amount on its own box without throwing', () => {
  expect(problems({ ...filled, igst: '0.00' })).toEqual(['igst']);
  expect(problems({ ...filled, cgst: 'ten' })).toEqual(['cgst']);
  expect(problems({ ...filled, cgst: '-5' })).toEqual(['cgst']);
});

it('refuses a CIN that doesn’t start with the CPIN', () => {
  expect(problems({ ...filled, cgst: '90', cin: '26110700000002SBIN' })).toEqual(['cin']);
});

it('words every refusal the route declares', () => {
  expect(Object.keys(PAYMENT_MESSAGES).toSorted()).toEqual([...(recordGstPayment.errors ?? [])].toSorted());
  expect(Object.keys(CANCEL_MESSAGES).toSorted()).toEqual([...(cancelGstPayment.errors ?? [])].toSorted());
});
