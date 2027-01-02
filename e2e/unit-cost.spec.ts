// A vehicle's own cost (D-105, RAD-278): on the units list and the unit's page for those who may see costs, and nowhere
// on them for anyone else.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const u = randomUUID().slice(0, 6).toUpperCase();
const SERIAL = `UC${u}`;
const today = indiaDate(new Date());
// The setup's calls are this file's own person's: the shared admin's requests a minute are spent by every file (RC-194).
let setup: APIRequestContext;

async function api<T>(path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await setup.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  setup = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Unit cost setup ${u}` })).email);
  await openYearFor(today);
  const { id: categoryId } = await api<{ id: string }>('/item-categories', { name: `Cost goods ${u}` });
  const { id: itemId } = await api<{ id: string }>('/items', { sku: `UC-${u}`, name: `Cost scooter ${u}`, categoryId, hsn: '9503', unit: 'NOS',
    barcode: null, serialised: true, hasChassis: true, purchasePrice: '30000' });
  const { id: locationId } = await api<{ id: string }>('/stock/locations', { code: `UC-${u}`, name: `Cost store ${u}`, kind: 'store' });
  await receiveStock([{ itemId, qty: '1', rate: '30000', units: [{ serialNo: SERIAL, chassisNo: `C${SERIAL}` }] }], locationId, today);
});
test.afterAll(async () => { await setup?.dispose(); });

/** The unit found on the list, then its page. */
async function find(page: Page) {
  await page.goto('/stock/units');
  await page.getByLabel('Serial or chassis number (the start of it)').fill(SERIAL);
  await page.getByRole('button', { name: 'Show' }).click();
  const row = page.getByRole('row').filter({ hasText: SERIAL });
  await expect(row).toHaveCount(1);
  return row;
}

test.describe('with the right to see costs', () => {
  test.use({ storageState: stateFor('owner') });
  test('the list and the unit page show the unit cost', async ({ page }) => {
    const row = await find(page);
    await expect(row).toContainText('30,000.00');
    await row.getByRole('link', { name: SERIAL }).click();
    await expect(page.locator('dl.unit-facts div').filter({ hasText: 'Unit cost' })).toContainText('30,000.00');
    await expectAccessible(page);
  });
});

test.describe('without it', () => {
  test.use({ storageState: stateFor('stores') });
  test('neither shows a cost', async ({ page }) => {
    const row = await find(page);
    await expect(page.getByRole('columnheader', { name: 'Unit cost' })).toHaveCount(0);
    await row.getByRole('link', { name: SERIAL }).click();
    await expect(page.locator('dl.unit-facts')).toBeVisible();
    await expect(page.getByText('Unit cost')).toHaveCount(0);
    await expect(page.getByText('30,000.00')).toHaveCount(0);
  });
});
