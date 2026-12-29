// RAD-254: a party's shipping address is saved on its page, fills the order's "Ship to" boxes, and is the order's own from then on.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const NAME = `Ship customer ${u}`;
const ITEM = `Ship helmet ${u}`;
let partyId = '';

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const post = async (path: string, data: unknown) => {
      const res = await admin.request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL! } });
      expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as { id: string };
    };
    partyId = (await post('/parties', { name: NAME, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null,
      email: null, addressLine1: '12 MG Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    const { id: categoryId } = await post('/item-categories', { name: `Ship goods ${u}` });
    await post('/items', { sku: `SH-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false,
      purchasePrice: '100' });
  } finally {
    await admin.close();
  }
});

const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const box = (page: Page) => page.getByRole('group', { name: 'Ship to' });
async function narrow(page: Page) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
}

test('saved on the party, filled on the order, kept on the order, changed and cleared there', async ({ page }) => {
  await page.goto(`/admin/parties/${partyId}`);
  await expect(fact(page, 'Shipping address')).toHaveText('Same as billing');
  const form = page.getByRole('form', { name: 'Change the party' });
  await form.getByLabel('Shipping address', { exact: true }).fill('7 Depot Road');
  await form.getByLabel('Shipping city').fill('Bengaluru');
  await form.getByLabel('Shipping PIN code').fill('560001');
  await form.getByLabel('Shipping state').selectOption('29');
  await form.getByRole('button', { name: 'Save party' }).click();
  await expect(fact(page, 'Shipping address')).toHaveText('7 Depot Road, Bengaluru, 560001, Karnataka (29)');
  await narrow(page);

  await page.goto('/sales/orders/new');
  await page.getByRole('combobox', { name: 'Customer' }).fill(NAME);
  await page.getByRole('option', { name: NAME }).first().click();
  await expect(box(page).getByLabel('Delivery address')).toHaveValue('7 Depot Road, Bengaluru 560001');
  await expect(box(page).getByLabel('Delivery state')).toHaveValue('29');
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line.getByLabel('Rate').fill('100');
  await narrow(page);
  await page.getByRole('button', { name: 'Save the order' }).click();
  await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/);
  await expect(fact(page, 'Ship to')).toHaveText(`${NAME}, 7 Depot Road, Bengaluru 560001, Karnataka`);
  const order = page.url();

  await page.goto(`${order}/edit`);
  await expect(box(page).getByLabel('Deliver to')).toHaveValue(NAME);
  await box(page).getByLabel('Deliver to').fill('Site office');
  await page.getByRole('button', { name: 'Save the order' }).click();
  await expect(fact(page, 'Ship to')).toHaveText('Site office, 7 Depot Road, Bengaluru 560001, Karnataka');

  await page.goto(`${order}/edit`);
  await expect(box(page).getByLabel('Deliver to')).toHaveValue('Site office');
  await box(page).getByLabel('Deliver to').fill('');
  await box(page).getByLabel('Delivery address').fill('');
  await box(page).getByLabel('Delivery state').selectOption('');
  await page.getByRole('button', { name: 'Save the order' }).click();
  await expect(page).toHaveURL(order);
  await expect(fact(page, 'Ship to')).toHaveCount(0);
});
