// Test round only, never merged (RAD-278, #1082: D-100, D-069): switching off an item or a place that still holds stock asks first. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate, quantityString } from '@radcore/lib-common';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [409, 422] });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), N = (what: string, v: unknown) => console.log(`VO ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
type I = 'held' | 'more' | 'none' | 'sold'; type L = 'two' | 'one' | 'empty'; const item = {} as Record<I, string>, place = {} as Record<L, string>, sku = (k: I) => `VO${k.toUpperCase()}-${u}`, code = (k: L) => `VO${k.toUpperCase()}-${u}`;
const raw = (r: APIRequestContext, method: 'post' | 'put' | 'patch', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
async function post(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<{ id: string }> { const res = await raw(r, method, path, data); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as { id: string }; }
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = c.request;
  try {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Switch goods ${u}` });
    for (const k of ['held', 'more', 'none', 'sold'] as const) item[k] = (await post(r, 'post', '/items', { sku: sku(k), name: `Switch ${k} ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' })).id;
    for (const k of ['two', 'one', 'empty'] as const) place[k] = (await post(r, 'post', '/stock/locations', { code: code(k), name: `Switch ${k} ${u}`, kind: 'store' })).id;
  } finally { await c.close(); }
  await receiveStock([{ itemId: item.held, qty: '3', rate: '100' }, { itemId: item.more, qty: '7', rate: '100' }], place.two, today); await receiveStock([{ itemId: item.held, qty: '1', rate: '100' }], place.one, today); const b = await receiveStock([{ itemId: item.sold, qty: '2', rate: '100' }], place.empty, today);
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL'], max: 1 }), two = quantityString().parse('2'); try { await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(), async (ctx) => { await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: today, outs: [{ itemId: item.sold, locationId: place.empty, qty: two, batches: [{ batchId: b[item.sold]!, qty: two }] }] }); }); } finally { await app.end(); }
});
const d = (page: Page) => page.getByRole('dialog'), press = (page: Page, name = 'Switch off') => d(page).getByRole('button', { name, exact: true }).click(), status = (page: Page) => page.locator('#main dl');
const fits = async (page: Page, what: string) => { for (const width of [1366, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => { const x = document.querySelector('[role="dialog"]')!; return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, x.scrollWidth - x.clientWidth); }), `${what} at ${width}`).toBeLessThanOrEqual(0); await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
const asks = async (page: Page, words: string) => { await expect(d(page).getByText(words)).toBeVisible(); N('says', await d(page).getByRole('alert').allInnerTexts()); };

test('o1 an item with stock asks, says how much, and goes off on the second press', async ({ page }) => {
  const words = 'This item still has 4 NOS in stock. Press Switch off again to switch it off anyway.', start = () => page.locator('#main').getByRole('button', { name: 'Switch off', exact: true }).click(); await page.goto(`/admin/items/${item.held}`);
  await start(); await press(page); await asks(page, words); await fits(page, 'item'); await d(page).getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(d(page)).toHaveCount(0); await page.reload(); await expect(page.locator('#main').getByRole('button', { name: 'Switch off', exact: true })).toBeVisible();
  // Going away and coming back asks again: the earlier press isn't remembered as a yes.
  await start(); await press(page); await asks(page, words); await page.keyboard.press('Escape'); await expect(d(page)).toHaveCount(0); await start(); await expect(d(page).getByText(words)).toHaveCount(0); await press(page); await asks(page, words); await press(page); await expect(d(page)).toHaveCount(0);
  const on = page.locator('#main').getByRole('button', { name: 'Switch back on', exact: true }); await expect(on).toBeVisible(); await expect(status(page)).toContainText('Switched off'); await on.click(); await press(page, 'Switch back on'); await expect(page.locator('#main').getByRole('button', { name: 'Switch off', exact: true })).toBeVisible();
});
for (const k of ['none', 'sold'] as const) test(`o2 an item ${k === 'none' ? 'never stocked' : 'all sold'} goes off at once`, async ({ page }) => {
  await page.goto(`/admin/items/${item[k]}`); await page.locator('#main').getByRole('button', { name: 'Switch off', exact: true }).click(); await press(page); await expect(d(page)).toHaveCount(0); await expect(page.locator('#main').getByRole('button', { name: 'Switch back on', exact: true })).toBeVisible();
});
test('o3 a place with stock asks, and an empty one goes off at once', async ({ page }) => {
  await page.goto('/admin/locations'); const start = async (k: L) => { const more = page.getByRole('button', { name: /more/i }), b = page.getByRole('button', { name: `Actions for location ${code(k)}`, exact: true }); await expect(page.getByRole('button', { name: /^Actions for/ }).first()).toBeVisible(); for (let n = 0; n < 10 && await b.count() === 0 && await more.count() > 0; n++) { await more.first().click(); await page.waitForTimeout(500); } await b.click(); await page.getByRole('menuitem', { name: 'Switch off' }).click(); };
  await start('two'); await press(page); await asks(page, 'This place still holds stock of 2 items. Press Switch off again to switch it off anyway.'); await fits(page, 'place'); await d(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  // Another place after that one asks for itself.
  await start('one'); await press(page); await asks(page, 'This place still holds stock of 1 item. Press Switch off again to switch it off anyway.'); await press(page); await expect(d(page)).toHaveCount(0); await expect(page.getByRole('row').filter({ hasText: code('one') })).toHaveCount(0); await expect(page.getByRole('row').filter({ hasText: code('two') })).toHaveCount(1);
  await start('empty'); await press(page); await expect(d(page)).toHaveCount(0); await expect(page.getByRole('row').filter({ hasText: code('empty') })).toHaveCount(0);
});
test('o4 other changes to them don’t ask', async ({ page }) => {
  await page.goto(`/admin/items/${item.more}`); const name = page.getByLabel('Name', { exact: true }); await name.fill(`Switch renamed ${u}`); await page.locator('#main').getByRole('button', { name: /^Save/ }).first().click(); await expect(page.getByRole('heading', { level: 1 })).toContainText(/renamed|VOMORE/); await page.reload(); await expect(page.getByLabel('Name', { exact: true })).toHaveValue(`Switch renamed ${u}`); await expect(page.locator('#main').getByRole('button', { name: 'Switch off', exact: true })).toBeVisible();
});
