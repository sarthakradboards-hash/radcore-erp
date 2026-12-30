// RAD-277: a save succeeds, but the old page stays until the next one arrives, and its Save still works. A second press
// there must not save again; a form that stays open saves again once something in it changes.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { indiaDate, percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import { expect, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
const today = () => indiaDate(new Date());
test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.use({ storageState: stateFor('admin') });

const u = randomBytes(3).toString('hex').toUpperCase();
const ITEM = { name: `Twice charger ${u}`, sku: `TW-${u}`, id: '' };
const PLACES = { stockroom: { name: `Twice stockroom ${u}`, id: '' }, showroom: { name: `Twice showroom ${u}`, id: '' } };
const line = (page: Page) => page.getByRole('group', { name: /^Line 1\b/ });
async function pick(page: Page, label: RegExp, text: string, within: Locator | Page = page) {
  const c = within.getByRole('combobox', { name: label });
  await c.click();
  await c.fill(text);
  await page.getByRole('option', { name: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().click();
}
test.beforeAll(async () => {
  await seedCompany();
  await openYearFor(today());
  const pool = new pg.Pool({ connectionString: APP_URL, max: 3 });
  try {
    const staff: Principal = { kind: 'user', userId: randomUUID(), ownScope: [], permissions: ['items:write', 'locations:write', 'gst:write', 'cost:read'] };
    await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, staff, randomUUID(), async (ctx: Ctx) => {
      await openFinancialYear(ctx, today());
      const { id: categoryId } = await addCategory(ctx, { name: `Twice cat ${u}` });
      const hsn = `8507${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-04-01', rate: percentString().parse('18'), source: 'E2E', note: null, reason: 'E2E' });
      ITEM.id = (await addItem(ctx, { sku: ITEM.sku, name: ITEM.name, categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
      PLACES.stockroom.id = (await addPlace(ctx, { code: `TR${u}`, name: PLACES.stockroom.name, kind: 'stores' })).id;
      PLACES.showroom.id = (await addPlace(ctx, { code: `TS${u}`, name: PLACES.showroom.name, kind: 'store' })).id;
    });
  } finally { await pool.end(); }
  await receiveStock([{ itemId: ITEM.id, qty: '20', rate: '500.00' }], PLACES.stockroom.id, today());
});

/** Presses the save with the next page held back, presses it again, and counts what was sent. */
async function pressTwice(page: Page, button: string, api: string, next: RegExp, change?: () => Promise<void>) {
  let sent = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === api) sent += 1; });
  let arrive = () => {};
  const held = new Promise<void>((resolve) => { arrive = resolve; });
  await page.route((url) => next.test(url.pathname), async (route) => { await held; await route.continue(); });
  const save = page.getByRole('button', { name: button });
  await save.click();
  await expect.poll(() => sent).toBe(1);
  await expect(save).toHaveAttribute('aria-busy', 'false');
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'already saved' })).toBeVisible();
  if (change !== undefined) {
    await change();
    await save.click();
    await expect(page.getByRole('alert').filter({ hasText: 'already saved' })).toBeVisible();
  }
  arrive();
  await expect(page).toHaveURL((url) => next.test(url.pathname));
  expect(sent).toBe(1);
}

async function fillTransfer(page: Page) {
  await page.goto('/stock/transfers/new');
  await pick(page, /^From$/, PLACES.stockroom.name);
  await pick(page, /^To$/, PLACES.showroom.name);
  await page.getByLabel('Reason').fill('Pressed twice');
  await pick(page, /^Item/, ITEM.name, line(page));
  await line(page).getByLabel('Quantity', { exact: true }).fill('2');
  await line(page).getByLabel(/^From batch B1 /).fill('2');
}
const TRANSFER = /^\/stock\/transfers\/[0-9a-f-]{36}$/;

test('a stock transfer pressed twice posts one', async ({ page }) => {
  await fillTransfer(page);
  await pressTwice(page, 'Transfer it', '/api/stock/transfers', TRANSFER);
});

test('a box changed while the next page is slow does not save a second one', async ({ page }) => {
  await fillTransfer(page);
  await pressTwice(page, 'Transfer it', '/api/stock/transfers', TRANSFER, () => page.getByLabel('Reason').fill('A second lot'));
});

test('a draft count pressed twice saves one', async ({ page }) => {
  await page.goto('/stock/counts/new');
  await pick(page, /^Place$/, PLACES.stockroom.name);
  await page.getByLabel('Reason').fill('Pressed twice');
  await pick(page, /^Item/, ITEM.name, line(page));
  await line(page).getByLabel('Batch', { exact: true }).selectOption({ label: 'B1' });
  await line(page).getByLabel('Found', { exact: true }).fill('1');
  await pressTwice(page, 'Save the count', '/api/stock/counts', /^\/stock\/counts\/[0-9a-f-]{36}$/);
});

test('a form that stays open saves again after a change', async ({ page }) => {
  await page.goto(`/admin/items/${ITEM.id}`);
  const name = page.getByRole('textbox', { name: /^Name/ });
  for (const again of ['first', 'second']) {
    await name.fill(`${ITEM.name} ${again}`);
    await page.getByRole('button', { name: 'Save item' }).click();
    await expect(page.getByRole('heading', { level: 1, name: new RegExp(`${ITEM.name} ${again}`) })).toBeVisible();
  }
});
