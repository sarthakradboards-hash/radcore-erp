import { expect, it } from 'vitest';
import { creditSteps, deliverySteps, invoiceSteps, orderProgress, orderSteps, quoteSteps, returnSteps } from './status.ts';

const keys = (steps: { key: string }[]) => steps.map((s) => s.key);

it('draws one path for a quote and its order: Quotation, Sent, Sales Order', () => {
  expect(quoteSteps('sent').map((x) => x.label)).toEqual(['Quotation', 'Sent', 'Sales Order']);
  expect(keys(quoteSteps('accepted'))).toEqual(['draft', 'sent', 'confirmed']);
  expect(keys(orderSteps('confirmed'))).toEqual(['draft', 'sent', 'confirmed']);
});

it('ends the path where a quote or an order stopped, when it left the usual path', () => {
  expect(keys(quoteSteps('declined'))).toEqual(['draft', 'sent', 'declined']);
  expect(keys(quoteSteps('expired'))).toEqual(['draft', 'sent', 'expired']);
  expect(keys(orderSteps('closed'))).toEqual(['draft', 'sent', 'confirmed', 'closed']);
  expect(keys(orderSteps('cancelled'))).toEqual(['draft', 'sent', 'confirmed', 'cancelled']);
  expect(orderSteps('cancelled').at(-1)?.label).toBe('Cancelled');
});

it('works out what is left to deliver and to invoice on each line, and the order’s invoice status', () => {
  const line = (qty: string, delivered: string, invoiced: string) => ({ qty, delivered, invoiced });
  expect(orderProgress('confirmed', [line('10', '6', '2.5')])).toEqual({ lines: [{ toDeliver: '4', toInvoice: '3.5' }], invoice: 'to_invoice' });
  expect(orderProgress('confirmed', [line('10', '6', '6')]).invoice).toBe('nothing');
  expect(orderProgress('confirmed', [line('10', '10', '10')]).invoice).toBe('invoiced');
  // Closed short: nothing more will be delivered, so what was delivered and billed is all of it.
  expect(orderProgress('closed', [line('10', '6', '6')])).toEqual({ lines: [{ toDeliver: '0', toInvoice: '0' }], invoice: 'invoiced' });
});

it('runs an invoice from draft to posted, and on to cancelled once it was cancelled', () => {
  expect(keys(invoiceSteps('draft'))).toEqual(['draft', 'posted']);
  expect(keys(invoiceSteps('posted'))).toEqual(['draft', 'posted']);
  expect(keys(invoiceSteps('cancelled'))).toEqual(['draft', 'posted', 'cancelled']);
});

it('runs a delivery or a return the same way, on to Cancelled once it was cancelled', () => {
  expect(keys(deliverySteps('posted'))).toEqual(['draft', 'posted']);
  expect(keys(deliverySteps('cancelled'))).toEqual(['draft', 'posted', 'cancelled']);
  expect(keys(returnSteps('cancelled'))).toEqual(['draft', 'posted', 'cancelled']);
});

it('runs a credit note like an invoice: draft, posted, and on to Cancelled once it was cancelled', () => {
  expect(keys(creditSteps('draft'))).toEqual(['draft', 'posted']);
  expect(keys(creditSteps('cancelled'))).toEqual(['draft', 'posted', 'cancelled']);
});
