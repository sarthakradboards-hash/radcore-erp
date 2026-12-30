// RAD-277: a new section or note box takes the cursor, so what is typed at once after adding it is not lost.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function api(r: APIRequestContext, path: string, data: unknown): Promise<{ id: string }> {
  const res = await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as { id: string };
}

async function pick(page: Page, label: string, name: string) {
  await page.getByRole('combobox', { name: label }).first().fill(name);
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).click();
}

for (const [url, partyLabel, kind, save] of [
  ['/sales/quotes/new', 'Customer', 'customer', 'Save the quote'],
  ['/purchases/orders/new', 'Supplier', 'supplier', 'Save the draft'],
] as const) {
  test(`${url}: a section and a note typed at once are saved`, async ({ page }) => {
    const u = randomUUID().slice(0, 4).toUpperCase();
    const item = `Focus charger ${u}`;
    const party = `Focus Traders ${u}`;
    const { id: categoryId } = await api(page.request, '/item-categories', { name: `Focus goods ${u}` });
    await api(page.request, '/items', { sku: `FOC-${u}`, name: item, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
    await api(page.request, '/parties', { name: party, kinds: [kind], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
      addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' });
    await page.goto(url);
    await pick(page, partyLabel, party);
    await pick(page, 'Item', item);
    await page.getByLabel(/^Rate/).first().fill('100');
    // No click into the boxes: the keys go to whatever has the cursor.
    await page.getByRole('button', { name: 'Add a section' }).click();
    await page.keyboard.type(`Accessories ${u}`);
    await expect(page.getByLabel('Section heading')).toHaveValue(`Accessories ${u}`);
    await page.getByRole('button', { name: 'Add a note' }).click();
    await page.keyboard.type(`With the charger ${u}`);
    await expect(page.getByLabel('Note', { exact: true })).toHaveValue(`With the charger ${u}`);
    // A text moved above an item line, then removed from there, leaves the line and its amount as they were.
    const amount = page.locator('#main .record-amount').first();
    await page.getByRole('button', { name: 'Move note 1 up' }).click();
    await page.getByRole('button', { name: 'Move note 1 up' }).click();
    await expect(amount).toContainText('₹100.00');
    await page.getByRole('button', { name: 'Remove note 1' }).click();
    await expect(amount).toContainText('₹100.00');
    await page.getByRole('button', { name: 'Add a note' }).click();
    await page.keyboard.type(`With the charger ${u}`);
    await page.getByRole('button', { name: save }).click();
    await expect(page).toHaveURL(new RegExp(`${url.replace('/new', '')}/[0-9a-f-]{36}$`));
    await expect(page.locator('#main')).toContainText(`Accessories ${u}`);
    await expect(page.locator('#main')).toContainText(`With the charger ${u}`);
  });
}
