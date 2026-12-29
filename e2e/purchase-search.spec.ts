// RAD-258: a purchase list's search looks over the whole list, not the rows on screen. One supplier's order sits behind 51
// newer ones, past the first page of 50; searching its name brings it up.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const OLD = `Search old supplier ${u}`;
const NEW = `Search new supplier ${u}`;

async function api<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `post ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    const { id: categoryId } = await api<{ id: string }>(r, '/item-categories', { name: `Search parts ${u}` });
    const { id: itemId } = await api<{ id: string }>(r, '/items', { sku: `PS-${u}`, name: `Search part ${u}`, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
    /** A supplier with `count` draft orders. */
    const orders = async (name: string, count: number) => {
      const { id: supplierId } = await api<{ id: string }>(r, '/parties', { name, kinds: ['supplier'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      for (let n = 0; n < count; n += 1) {
        await api(r, '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId, qty: '1', rate: '100' }], texts: [] });
      }
    };
    await orders(OLD, 1);
    await orders(NEW, 51);
  } finally {
    await admin.close();
  }
});

test('a purchase order past the first page is found by its supplier’s name', async ({ page }) => {
  await page.goto('/purchases/orders');
  const table = page.getByRole('table');
  await expect(table.getByRole('cell', { name: NEW }).first()).toBeVisible();
  await expect(table.getByRole('cell', { name: OLD })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Search by number or party' }).fill(OLD);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(table.getByRole('cell', { name: OLD })).toHaveCount(1);
  await expect(table.getByRole('cell', { name: NEW })).toHaveCount(0);
  await expectAccessible(page);
});
