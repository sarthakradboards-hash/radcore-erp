// SCRATCH, never merged: pictures of the line table for RAD-277, with made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { stateFor } from './people.ts';
import { room, shoot } from './zz-shoot.ts';

test.use({ storageState: stateFor('admin') });
const u = randomUUID().slice(0, 4).toUpperCase();
const ITEMS = [`Charger ${u}`, `City scooter with a long name, 48 V ${u}`, `Helmet ${u}`];
const BUYER = `Asha Traders ${u}`;
const SELLER = `Deccan Parts ${u}`;
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function api<T>(r: APIRequestContext, path: string, data: unknown): Promise<T> {
  const res = await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const r = admin.request;
  const { id: categoryId } = await api<{ id: string }>(r, '/item-categories', { name: `Goods ${u}` });
  for (const [i, name] of ITEMS.entries()) {
    await api(r, '/items', { sku: `S${i}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
  }
  for (const [name, kind] of [[BUYER, 'customer'], [SELLER, 'supplier']]) {
    await api(r, '/parties', { name, kinds: [kind], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
      addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' });
  }
  await admin.close();
});

async function pick(page: Page, box: ReturnType<Page['getByRole']>, name: string) {
  await box.fill(name);
  await page.getByRole('option', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).click();
}

for (const [shot, url, add] of [['quote', '/sales/quotes/new', 'Add a line'], ['order', '/sales/orders/new', 'Add a line'], ['po', '/purchases/orders/new', 'Add a line']] as const) {
  test(shot, async ({ page }) => {
    await page.goto(url);
    for (const [i, name] of ITEMS.entries()) {
      if (i > 0) await page.getByRole('button', { name: add, exact: true }).click();
      const line = page.getByRole('group', { name: new RegExp(`^Line ${i + 1}\\b`) });
      await pick(page, line.getByRole('combobox', { name: 'Item' }), name);
      await line.getByLabel(/^Rate/).fill(['100.00', '4500000.00', '799.00'][i]!);
    }
    await page.getByRole('button', { name: 'Add a section' }).click();
    await page.getByLabel('Section heading').fill('Accessories');
    await page.getByRole('button', { name: 'Add a note' }).click();
    await page.getByLabel('Note', { exact: true }).fill('Delivered with the charger');
    await shoot(page, `${shot}-filled`);
    // Pressed with no party: the refused form. Then with one, so the save goes through to the view page.
    await page.getByRole('button', { name: /^(Save|Create)/ }).last().click();
    await shoot(page, `${shot}-refused`);
    await pick(page, page.getByRole('combobox', { name: shot === 'po' ? 'Supplier' : 'Customer' }), shot === 'po' ? SELLER : BUYER);
    await page.getByRole('button', { name: /^(Save|Create)/ }).last().click();
    await expect(page).toHaveURL(/\/[0-9a-f-]{36}$/, { timeout: 20_000 });
    await shoot(page, `${shot}-view`);
  });
}

// The view pages of documents the flows before this left behind: pictures of the first of each list, room for the first five.
for (const list of ['sales/quotes', 'sales/orders', 'sales/deliveries', 'sales/invoices', 'sales/delivery-returns', 'sales/credit-notes', 'purchases/orders',
  'purchases/receipts', 'purchases/bills', 'purchases/returns', 'stock/adjustments', 'stock/transfers', 'stock/counts', 'stock/job-work', 'accounts/expenses']) {
  test(`view ${list}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(`/${list}`);
    const rows = page.locator(`#main table a[href^="/${list}/"]`).filter({ hasNotText: /^New/ });
    const found = await rows.first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    if (!found) { console.log(`NONE ${list}`); return; }
    const hrefs = (await rows.evaluateAll((all) => all.map((a) => a.getAttribute('href')!))).slice(0, 5);
    for (const [i, href] of hrefs.entries()) {
      await page.goto(href);
      await expect(page.locator('#main table').first()).toBeVisible({ timeout: 15_000 });
      if (i === 0) await shoot(page, list.replace('/', '-'));
      else {
        await page.setViewportSize({ width: 1024, height: 768 });
        await room(page, list.replace('/', '-'));
        await page.setViewportSize({ width: 1366, height: 768 });
      }
    }
  });
}

test('view price approval', async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const r = admin.request;
  const { id: categoryId } = await api<{ id: string }>(r, '/item-categories', { name: `Priced ${u}` });
  const { id: itemId } = await api<{ id: string }>(r, '/items', { sku: `P-${u}`, name: `Priced scooter with a long name ${u}`, categoryId, hsn: '9503', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
  const list = await api<{ draftId: string }>(r, '/price-lists', { name: `Shots list ${u}`, taxInclusive: false });
  const res = await r.put(`/api/price-lists/versions/${list.draftId}/rates`, { data: { id: list.draftId, rates: [{ itemId, rate: '45678.95' }] },
    headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), await res.text()).toBe(200);
  await api(r, `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  await admin.close();
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  const page = await owner.newPage();
  await page.goto('/admin/price-approvals');
  await page.getByRole('button', { name: /^Review/ }).first().click();
  await expect(page.locator('#main .kit-table-stack').last()).toBeVisible({ timeout: 15_000 });
  await shoot(page, 'price-approval');
  await owner.close();
});
