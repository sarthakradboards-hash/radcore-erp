import { expect, test } from 'vitest';
import { PAYMENT_MESSAGES } from '../../accounts/payments/payment-form.tsx';
import { INVOICE_MESSAGES } from './shared.ts';

// Refusals the sales flow can meet must be in the screen's words, not the server's (RAD-222).
test('the invoice and payment refusals are worded', () => {
  expect(PAYMENT_MESSAGES['date_in_future']).toBe('The date can’t be after today.');
  expect(INVOICE_MESSAGES['use_job']).toBe('The service bay takes only the parts fitted to a job.');
});
