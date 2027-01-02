import { expect, it } from 'vitest';
import { missingForInvoice } from './buyer-address-hint.tsx';

const read = { limit: '50000.00', basis: 'invoice_value' as const };
const party = { gstin: null, addressLine1: null, city: 'Surat', pincode: '' };

it('names the missing parts of the address for an unregistered buyer at or above the limit', () => {
  expect(missingForInvoice(party, { total: '50000.00' }, read)).toEqual(['address', 'PIN code']);
  expect(missingForInvoice(party, { total: '49999.00' }, read)).toEqual([]);
  expect(missingForInvoice({ ...party, gstin: '24AAAAA0000A1Z5' }, { total: '90000.00' }, read)).toEqual([]);
  // On the taxable value, judged only where the page has it.
  expect(missingForInvoice(party, { total: '59000.00', taxable: '49000.00' }, { ...read, basis: 'taxable_value' })).toEqual([]);
  expect(missingForInvoice(party, { total: '59000.00' }, { ...read, basis: 'taxable_value' })).toEqual([]);
});
