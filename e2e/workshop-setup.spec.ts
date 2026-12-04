// RAD-190 (ADR-011 §6, M6-W11): the admin adds a spare part that fits one model, on the spare parts screen. The items,
// the product type and its two models are seeded through the API, new each run, so no other journey's catalog changes.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
let api: APIRequestContext;

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Workshop ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E workshop ${R}` });
  const item = async (sku: string, name: string) => (await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-${sku}`, name, categoryId,
    hsn: '8714', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E wheel ${R}` });
  await send('put', `/service/product-types/${typeId}/checklist`, { items: ['Tyre', 'Brakes'] });
  for (const m of ['A1', 'B2']) {
    await send('put', `/service/models/${await item(m, `E2E model ${m} ${R}`)}`, { productTypeId: typeId, warrantyMonths: 12 });
  }
  await item('PART', `E2E tyre ${R}`);
});
test.afterAll(async () => { await api?.dispose(); });
// The page signs in as the seeded admin, with the API session's cookies.
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

test('the admin adds a spare part that fits one model', async ({ page }) => {
  await page.goto('/admin/workshop/parts');
  await expect(page.getByRole('heading', { level: 1, name: 'Spare parts' })).toBeVisible();
  await page.getByRole('group', { name: 'Product type' }).getByRole('button', { name: `E2E wheel ${R}` }).click();
  await expect(page.getByText('No parts for this product type yet.')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Add a part' }).click();
  const dialog = page.getByRole('dialog');
  const box = dialog.getByRole('combobox', { name: /Item/ });
  await box.click();
  await box.fill(`E2E tyre ${R}`);
  await page.getByRole('option', { name: new RegExp(`E2E tyre ${R}`) }).first().click();
  await dialog.getByRole('checkbox', { name: `E2E model A1 ${R}` }).check();
  await dialog.getByLabel('Warranty months', { exact: true }).fill('3');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row').filter({ hasText: `E2E tyre ${R}` });
  await expect(row).toContainText(`E2E model A1 ${R}`);
  await expect(row).not.toContainText(`E2E model B2 ${R}`);
  await expect(row).toContainText('3 months');
  await expect(row).toContainText('Not on the price list');
});

test('the admin opens workshop setup and sees the seeded type and models', async ({ page }) => {
  await page.goto('/admin/workshop');
  await expect(page.getByRole('heading', { level: 1, name: 'Workshop setup' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: `E2E model A1 ${R}` })).toContainText(`E2E wheel ${R}`);
  await expectAccessible(page);
});

test('an emptied checklist is refused on the form, not saved', async ({ page }) => {
  await page.goto('/admin/workshop');
  await page.getByRole('button', { name: `Actions for E2E wheel ${R}` }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Checklist')).toHaveValue(/Tyre\s+Brakes/);
  await dialog.getByLabel('Checklist').fill('');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toContainText('A checklist can’t be emptied here');
});
