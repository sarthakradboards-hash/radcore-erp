// A refused save is always seen (RAD-252): on a long New invoice, scrolled to the foot where the save bar is, a refusal
// that no one box is at fault for is brought on screen, again when the same words come back. By mouse and by keyboard, at
// normal size and 320 px. A refusal with a box at fault is form-focus-picker.spec.ts's: the box gets the cursor.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), expectedStatuses: [422] });

const u = randomUUID().slice(0, 6).toUpperCase();
const PLACE = `Seen store ${u}`;
const ITEM = `Seen part ${u}`;
const CUSTOMER = `Seen customer ${u}`;
const REASON = 'Made-up reason this save was refused';

async function api<T>(request: APIRequestContext, baseURL: string, method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const res = await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    await api(r, baseURL!, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, baseURL!, 'post', '/item-categories', { name: `Seen goods ${u}` });
    const { id: itemId } = await api<{ id: string }>(r, baseURL!, 'post', '/items', { sku: `SN-${u}`, name: ITEM, categoryId, hsn: '9503',
      unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
    const { id: placeId } = await api<{ id: string }>(r, baseURL!, 'post', '/stock/locations', { code: `SN-${u}`, name: PLACE, kind: 'store' });
    await receiveStock([{ itemId, qty: '5', rate: '30' }], placeId, today);
    await api(r, baseURL!, 'post', '/parties', { name: CUSTOMER, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
  } finally {
    await admin.close();
  }
});

/** The reason, wholly on screen and not under the sticky header. */
async function expectSeen(page: Page) {
  const alert = page.getByRole('alert').filter({ hasText: REASON });
  await expect(alert).toBeInViewport({ ratio: 1 });
  const top = await alert.evaluate((el) => el.getBoundingClientRect().top);
  const header = await page.locator('.shell-header').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(top).toBeGreaterThanOrEqual(header);
}

const toFoot = (page: Page) => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

for (const width of [1280, 320]) {
  test(`a refusal at the top of a long New invoice is brought on screen, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 500 });
    await page.route('**/api/sales/quick-bills', (route) => (route.request().method() !== 'POST' ? route.fallback()
      : route.fulfill({ status: 422, contentType: 'application/json',
        body: JSON.stringify({ code: 'refused_for_this_test', message: REASON, requestId: 'r1', issues: [] }) })));
    await page.goto('/sales/invoices/new-items');
    const customer = page.getByRole('combobox', { name: 'Customer', exact: true });
    await customer.fill(CUSTOMER);
    await page.getByRole('option', { name: CUSTOMER, exact: true }).click();
    await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
    await page.getByRole('searchbox', { name: 'Search or scan' }).fill(`SN-${u}`);
    await page.getByRole('button', { name: new RegExp(`^${ITEM} SN-`) }).click();
    await page.getByRole('group', { name: ITEM }).getByLabel('Rate before GST').fill('100.00');
    await page.getByRole('button', { name: 'Add cash', exact: true }).click();
    await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('105.00');

    const save = page.getByRole('button', { name: 'Save the invoice', exact: true });
    await toFoot(page);
    // The top of the form, where the reason shows, is off screen.
    await expect(customer).not.toBeInViewport();
    await save.click();
    await expectSeen(page);

    // The same words again, by keyboard: brought on screen again, and what was typed stays.
    await toFoot(page);
    await save.press('Enter');
    await expectSeen(page);
    await expect(customer).toHaveValue(CUSTOMER);
  });
}
