import { expect, it } from 'vitest';
import { bookingSchema, onlyUnit } from './booking-values.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { orderLineId: id(1), leadId: '', serialNo: ' MD2-001 ', reference: '', amount: '5000', accountId: id(2), businessDate: '2026-11-22' };

it('sends the advance nested, with the serial number trimmed', () => {
  expect(bookingSchema.parse(base)).toEqual({
    orderLineId: id(1), serialNo: 'MD2-001', advance: { amount: '5000', accountId: id(2), businessDate: '2026-11-22' },
  });
});

it('asks for a line, a serial number, an amount and an account before it can be sent', () => {
  const bad = bookingSchema.safeParse({ ...base, orderLineId: '', serialNo: '', amount: '', accountId: '' });
  expect(bad.success ? [] : bad.error.issues.map((i) => i.path[0]).sort()).toEqual(['accountId', 'amount', 'orderLineId', 'serialNo']);
});

it('sends a typed reference with the advance, and none when the box is empty', () => {
  expect(bookingSchema.parse({ ...base, reference: ' UTR-1 ' }).advance).toMatchObject({ reference: 'UTR-1' });
  expect(bookingSchema.parse({ ...base, reference: '  ' }).advance).not.toHaveProperty('reference');
});

it('sends the enquiry only when one is chosen', () => {
  expect(bookingSchema.parse({ ...base, leadId: '' })).not.toHaveProperty('leadId');
  expect(bookingSchema.parse({ ...base, leadId: id(3) })).toMatchObject({ leadId: id(3) });
});

it('fills in the only free unit, never a damaged one or one of several', () => {
  const unit = { serialNo: 'MD2-001', condition: 'new' };
  expect([onlyUnit([unit], false), onlyUnit([{ ...unit, condition: 'damaged' }], false), onlyUnit([unit, unit], false), onlyUnit([unit], true)])
    .toEqual(['MD2-001', null, null, null]);
});
