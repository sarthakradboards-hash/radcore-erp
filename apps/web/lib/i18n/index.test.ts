import { expect, it } from 'vitest';
import { admin } from './admin.ts';
import { books } from './books.ts';
import { core, t } from './index.ts';
import { bank } from './bank.ts';
import { bookings } from './bookings.ts';
import { deliveries } from './deliveries.ts';
import { expenses } from './expenses.ts';
import { expenseEntries } from './expense-entries.ts';
import { expenseForm } from './expense-form.ts';
import { gst } from './gst.ts';
import { approvals } from './approvals.ts';
import { payments } from './payments.ts';
import { period } from './period.ts';
import { purchaseBills } from './purchase-bills.ts';
import { purchases } from './purchases.ts';
import { quickBill } from './quick-bill.ts';
import { reports } from './reports.ts';
import { testRides } from './test-rides.ts';
import { transfers } from './transfers.ts';
import { tdsDeposits } from './tds-deposits.ts';
import { tds } from './tds.ts';
import { vyapar } from './vyapar.ts';
import { collect } from './collect.ts';
import { creditNotes } from './credit-notes.ts';
import { crm } from './crm.ts';
import { dashboard } from './dashboard.ts';
import { invoices } from './invoices.ts';
import { inward } from './inward.ts';
import { kit } from './kit.ts';
import { masters } from './masters.ts';
import { sales } from './sales.ts';
import { stock } from './stock.ts';

it('fills placeholders and leaves an unknown one visible', () => {
  expect(t('error.reference', { id: 'abc123' })).toBe('Reference: abc123');
  expect(t('error.reference')).toBe('Reference: {id}');
  expect(t('notFound.title')).toBe('Page not found');
  expect(t('error.reference', {} as Record<string, string>)).toBe('Reference: {id}');
  expect(t('error.reference', Object.create({ id: 'inherited' }) as Record<string, string>)).toBe('Reference: {id}');
});

it('keeps each catalogue under its own prefix, so no key replaces another', () => {
  const catalogues = { core, admin, masters, books, bank, period, transfers, tds, tdsDeposits, vyapar, expenses, expenseEntries, expenseForm, gst, collect, payments, sales, invoices, approvals, deliveries, creditNotes, testRides, bookings, quickBill, reports, inward, crm, stock, purchases, purchaseBills, kit, dashboard };
  const seen = new Map<string, string>();
  for (const [name, catalogue] of Object.entries(catalogues)) {
    for (const key of Object.keys(catalogue)) {
      expect(seen.get(key), `"${key}" is in both ${seen.get(key) ?? ''} and ${name}`).toBeUndefined();
      seen.set(key, name);
    }
  }
  expect(Object.keys(admin).every((k) => k.startsWith('admin.'))).toBe(true);
  expect(Object.keys(masters).every((k) => k.startsWith('admin.'))).toBe(true);
  expect(Object.keys(kit).every((k) => k.startsWith('kit.'))).toBe(true);
  expect(Object.keys(dashboard).every((k) => k.startsWith('dash.'))).toBe(true);
  expect(Object.keys(inward).every((k) => k.startsWith('inward.'))).toBe(true);
  expect(Object.keys(crm).every((k) => k.startsWith('crm.'))).toBe(true);
  expect(Object.keys(purchases).every((k) => k.startsWith('purchases.'))).toBe(true);
  expect(Object.keys(stock).every((k) => k.startsWith('stock.'))).toBe(true);
  expect(Object.keys(books).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys(collect).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys(payments).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys(bank).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys(vyapar).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys(period).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys(transfers).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys({ ...expenses, ...expenseEntries, ...expenseForm, ...tdsDeposits, ...tds, ...vyapar }).every((k) => k.startsWith('books.'))).toBe(true);
  expect(Object.keys(gst).every((k) => k.startsWith('gst.'))).toBe(true);
  expect(Object.keys(reports).every((k) => k.startsWith('reports.'))).toBe(true);
  expect(Object.keys(purchaseBills).every((k) => k.startsWith('purchases.bill'))).toBe(true);
  expect(Object.keys(sales).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(invoices).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(approvals).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(creditNotes).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(quickBill).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(testRides).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(bookings).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(deliveries).every((k) => k.startsWith('sales.'))).toBe(true);
  expect(Object.keys(core).some((k) => k.startsWith('admin.') || k.startsWith('books.') || k.startsWith('kit.'))).toBe(false);
});
