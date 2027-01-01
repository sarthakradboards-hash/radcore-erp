// RAD-278 (D-074, D-088, D-076, D-008): a quote cannot run out before its date; one past its date warns and still confirms;
// an order the checks stop says it is waiting, on the quote and on the order, and is confirmed from the quote. Made-up records.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const PARTY = `Waiting dealer ${u}`;
const ITEM = `Waiting part ${u}`;
const daysAgo = (n: number) => indiaDate(new Date(Date.now() - n * 86_400_000));

async function api<T>(request: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

let quoteId = '';
test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    await openYearFor(daysAgo(2));
    await openYearFor(daysAgo(0));
    await api(r, 'put', '/gst/rates', { hsn: '8714', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Waiting goods ${u}` });
    const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `WT-${u}`, name: ITEM, categoryId, hsn: '8714', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '50' });
    // No credit limit: confirming its order stops for an override (ADR-007 §9).
    const { id: partyId } = await api<{ id: string }>(r, 'post', '/parties', { name: PARTY, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' });
    ({ id: quoteId } = await api<{ id: string }>(r, 'post', '/sales/quotes', { partyId, businessDate: daysAgo(2), validUntil: daysAgo(1), notes: null,
      lines: [{ itemId, qty: '1', rate: '100', discountPercent: '0' }], texts: [] }));
    await api(r, 'post', `/sales/quotes/${quoteId}/send`, { id: quoteId });
  } finally {
    await admin.close();
  }
});

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dialog = (page: Page) => page.getByRole('dialog');
const row = (page: Page) => page.getByRole('row').filter({ hasText: PARTY });

test('a valid-until before the quote’s date is said on the form', async ({ page, pageProblems }) => {
  await page.goto('/sales/quotes/new');
  await expect(page.getByLabel('Date', { exact: true })).not.toHaveValue('');
  await page.getByRole('combobox', { name: 'Customer' }).fill(PARTY);
  await page.getByRole('option', { name: PARTY }).first().click();
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line.getByLabel('Rate').fill('100');
  await page.getByLabel('Valid until').fill(daysAgo(1));
  await btn(page, 'Save the quote').click();
  await expect(page.getByText('Valid until cannot be before the quote’s date')).toBeVisible();
  await expect(page).toHaveURL(/\/sales\/quotes\/new$/);
  // The refusal may be the form's own or the server's; either way nothing else is wrong.
  pageProblems.splice(0);
});

test('an expired quote warns and confirms, and its stopped order says it is waiting', async ({ page, pageProblems }) => {
  await page.goto('/sales/quotes');
  await expect(row(page)).toContainText('Past its date');
  await page.goto(`/sales/quotes/${quoteId}`);
  await expect(page.getByText('This quote is past its valid-until date.')).toBeVisible();
  await btn(page, 'Confirm').click();
  await expect(dialog(page)).toContainText('This quote is past its valid-until date.');
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog(page).getByRole('alert').first()).toContainText('needs someone else to approve an override');
  // Closed without asking: the quote says its order waits, and still confirms it.
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/);
  const order = new URL(page.url()).pathname;
  await page.goto(`/sales/quotes/${quoteId}`);
  await expect(page.getByText('Accepted, order waiting')).toBeVisible();
  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await dialog(page).getByRole('button', { name: 'Ask for an override' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.goto(order);
  await expect(page.getByText('Draft · Waiting for approval')).toBeVisible();
  // Asked once: the order has no Confirm, and the quote's says it is waiting and does not offer to ask again.
  await expect(btn(page, 'Confirm')).toHaveCount(0);
  await page.goto(`/sales/quotes/${quoteId}`);
  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog(page)).toContainText('An override has been asked for.');
  await expect(dialog(page).getByRole('button', { name: 'Ask for an override' })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await page.goto('/sales/orders');
  await expect(row(page)).toContainText('Waiting for approval');
  // On a phone's card the second badge stands beside the status, not inside it.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(row(page).locator('.kit-badge', { hasText: 'Waiting for approval' })).toHaveText('Waiting for approval');
  await expect(page.locator('.kit-badge .kit-badge')).toHaveCount(0);
  await page.goto('/sales/quotes');
  await expect(row(page)).toContainText('Accepted, order waiting');
  expect(pageProblems.splice(0)).toEqual(Array(3).fill(expect.stringMatching(/^HTTP 422: POST .*\/confirm$/)));
});
