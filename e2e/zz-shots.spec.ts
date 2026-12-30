// SCRATCH, never merged: pictures of the line table for RAD-277, with made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { stateFor } from './people.ts';
import { shoot } from './zz-shoot.ts';

test.use({ storageState: stateFor('admin') });
const u = randomUUID().slice(0, 4).toUpperCase();
const ITEMS = [`Charger ${u}`, `City scooter with a long name, 48 V ${u}`];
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
      await line.getByLabel(/^Rate/).fill(i === 0 ? '100.00' : '45000.00');
    }
    await page.getByRole('button', { name: 'Add a section' }).click();
    await page.keyboard.type('Accessories');
    await page.getByRole('button', { name: 'Add a note' }).click();
    await page.keyboard.type('Delivered with the charger');
    await page.getByRole('button', { name: add, exact: true }).click();
    await shoot(page, `${shot}-filled`);
    await page.getByRole('button', { name: /^(Save|Create)/ }).last().click();
    await shoot(page, `${shot}-refused`);
  });
}
