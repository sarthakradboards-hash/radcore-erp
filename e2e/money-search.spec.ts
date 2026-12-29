// Payments and expenses search the whole list (RAD-259): a record that is not on the first page is found by its party's
// name. The page's read is cut to one row, so two records are enough and other journeys' lists aren't crowded.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const SOUGHT = `Search sought ${u}`;
const NEWER = `Search newer ${u}`;
const enc = (v: unknown) => encodeURIComponent(JSON.stringify(v));

async function api<T>(request: APIRequestContext, baseURL: string, method: 'get' | 'post', path: string, data?: unknown): Promise<T> {
  const res = await request[method](`/api${path}`, method === 'get' ? {} : { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    const accounts = await api<{ items: { id: string; cash: boolean }[] }>(r, baseURL!, 'get', `/money-accounts?input=${enc({})}`);
    const chart = await api<{ items: { id: string; type: string; controlKind: string }[] }>(r, baseURL!, 'get', `/accounts?input=${enc({})}`);
    const { id: accountId } = await api<{ id: string }>(r, baseURL!, 'post', '/accounts',
      { name: `Search cost ${u}`, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id });
    const { id: categoryId } = await api<{ id: string }>(r, baseURL!, 'post', '/expense-categories',
      { name: `Search category ${u}`, credit: 'allowed', blockedClause: null, accountIds: [accountId] });
    // The sought one first, so the other is newer and takes the first page.
    for (const name of [SOUGHT, NEWER]) {
      const { id: partyId } = await api<{ id: string }>(r, baseURL!, 'post', '/parties', { name, kinds: ['customer', 'supplier'], gstin: null, pan: null,
        composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      await api(r, baseURL!, 'post', '/payments', { kind: 'receipt', partyId, businessDate: today, amount: '1.00', accountId: accounts.items.find((a) => !a.cash)!.id });
      await api(r, baseURL!, 'post', '/expenses', { businessDate: today, supplierId: partyId, supplierInvoiceNumber: `INV-${u}`, supplierInvoiceDate: today,
        supplierGstin: null, payFromAccountId: null, statedTotal: '100', fileId: null, notes: null,
        lines: [{ categoryId, accountId, description: null, taxable: '100', gstRate: '0', cgst: '0', sgst: '0', igst: '0' }] });
    }
  } finally {
    await admin.close();
  }
});

async function findsBeyondTheFirstPage(page: Page, path: 'payments' | 'expenses') {
  await page.route(`**/api/${path}?*`, (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('input', JSON.stringify({ ...(JSON.parse(url.searchParams.get('input')!) as object), limit: 1 }));
    return route.continue({ url: url.toString() });
  });
  await page.goto(`/accounts/${path}`);
  const rows = page.getByRole('table').getByRole('row');
  await expect(rows.filter({ hasText: NEWER })).toHaveCount(1);
  await expect(rows.filter({ hasText: SOUGHT })).toHaveCount(0);
  await page.getByRole('searchbox', { name: `Search by number or ${path === 'payments' ? 'party' : 'payee'}` }).fill(SOUGHT);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(rows.filter({ hasText: SOUGHT })).toHaveCount(1);
  await expect(rows.filter({ hasText: NEWER })).toHaveCount(0);
  // What was typed never reaches the page's address.
  expect(new URL(page.url()).search).toBe('');
}

test('Payments finds a receipt that is not on the first page', async ({ page }) => { await findsBeyondTheFirstPage(page, 'payments'); });
test('Expenses finds an expense that is not on the first page', async ({ page }) => { await findsBeyondTheFirstPage(page, 'expenses'); });
