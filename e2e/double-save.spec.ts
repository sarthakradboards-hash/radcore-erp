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
  await fillBoxes(page);
}
async function fillBoxes(page: Page) {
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
  await pressTwice(page, 'Transfer it', '/api/stock/transfers', TRANSFER, async () => {
    // Typing while the save is held is shown at once: the lock doesn't hold the screen back.
    await page.getByLabel('Reason').pressSequentially(' and more', { delay: 10 });
    await expect(page.getByLabel('Reason')).toHaveValue('Pressed twice and more', { timeout: 1_000 });
  });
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
  await page.goto('/admin/company');
  // The second line is optional, and left empty again at the end.
  for (const line of [`Twice ${u}`, '']) {
    await page.getByLabel('Address, second line (optional)').fill(line);
    await page.getByRole('textbox', { name: /^Reason/ }).fill('Pressed twice');
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/admin/company') && r.request().method() !== 'GET');
    await page.getByRole('button', { name: 'Save company' }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByRole('textbox', { name: /^Reason/ })).toHaveValue('');
  }
});

test('a next page that fails to load leaves no dead save', async ({ page, pageProblems }) => {
  await fillTransfer(page);
  await page.route((url) => TRANSFER.test(url.pathname), (route) => route.fulfill({ status: 500, contentType: 'text/html', body: '<h1>Down</h1>' }));
  await page.getByRole('button', { name: 'Transfer it' }).click();
  await expect(page.getByRole('button', { name: 'Transfer it' })).toHaveCount(0);
  pageProblems.length = 0; // the failure is this test's own
});

test('a dialog opened again saves a second time at once', async ({ page }) => {
  await page.goto('/admin/items');
  for (const name of [`Twice first ${u}`, `Twice second ${u}`]) {
    await page.getByRole('button', { name: 'New category' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Category name').fill(name);
    await dialog.getByRole('button', { name: 'New category' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: `Category ${name} is saved` })).toBeAttached();
  }
});

test('a menu link works while the answer to a save is held back', async ({ page, pageProblems }) => {
  await fillTransfer(page);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/stock/transfers', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await held;
    return route.continue();
  });
  await page.getByRole('button', { name: 'Transfer it' }).click();
  page.on('dialog', (d) => void d.accept());
  await page.locator('header .shell-apps').click();
  await expect(page).not.toHaveURL(/\/stock\/transfers/);
  answer();
  pageProblems.length = 0; // a save left behind is this test's own
});

test('Show pressed twice with other dates is never called saved', async ({ page }) => {
  await page.goto('/accounts/reports/profit-and-loss');
  for (const to of ['2026-04-30', '2026-05-31']) {
    await page.getByLabel('To', { exact: true }).fill(to);
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'already saved' })).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`to=${to}`));
  }
});

test('a save that answers after Back leaves a new form alone, and says where it went', async ({ page }) => {
  // By the app's own links, so Back stays inside it and the slow save is still running.
  await page.goto('/stock/transfers');
  const start = page.getByRole('link', { name: 'New transfer' }).first();
  await start.click();
  await fillBoxes(page);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  let sent = 0;
  await page.route('**/api/stock/transfers', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    sent += 1;
    await held;
    return route.continue();
  });
  await page.getByRole('button', { name: 'Transfer it' }).click();
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/stock\/transfers$/);
  await start.click();
  await page.getByLabel('Reason').fill('The next one');
  answer();
  const link = page.getByRole('link', { name: 'Saved — open it' });
  await expect(link).toHaveAttribute('href', TRANSFER);
  await expect(page).toHaveURL(/\/stock\/transfers\/new$/);
  await expect(page.getByLabel('Reason')).toHaveValue('The next one');
  expect(sent).toBe(1);
  // In the page's flow, over nothing; no timer takes it away; "stay" at the leave question keeps it.
  await expect(page.locator('.kit-saved-link')).toHaveCSS('position', 'static');
  await page.waitForTimeout(16_000);
  page.once('dialog', (d) => void d.dismiss());
  await link.click();
  await expect(link).toBeVisible();
  await expect(page).toHaveURL(/\/stock\/transfers\/new$/);
  // Seen, then left for another page: gone.
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/stock\/transfers$/);
  await expect(link).toHaveCount(0);
});

/** A new transfer whose save is held back, left by Back, and the next one opened; call the result to let it answer. */
async function leaveSlowTransfer(page: Page) {
  await page.goto('/stock/transfers');
  const start = page.getByRole('link', { name: 'New transfer' }).first();
  await start.click();
  await fillBoxes(page);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/stock/transfers', async (route) => {
    if (route.request().method() === 'POST') await held;
    return route.continue();
  });
  await page.getByRole('button', { name: 'Transfer it' }).click();
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/stock\/transfers$/);
  await start.click();
  return answer;
}

test('the saved link arriving does not move the box being typed in further down', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 });
  const answer = await leaveSlowTransfer(page);
  const box = page.getByLabel('Reason');
  await box.fill('Typing further down');
  await box.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 100));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const before = (await box.boundingBox())!.y;
  answer();
  await expect(page.locator('.kit-saved-link')).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(Math.abs((await box.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
});

test('a list open at the top of the page stays at its box when the saved link arrives', async ({ page }) => {
  const answer = await leaveSlowTransfer(page);
  const box = page.getByRole('combobox', { name: /^From$/ });
  await box.click();
  await box.fill(PLACES.stockroom.name);
  const list = page.locator('[cmdk-list]:visible');
  await expect(list).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  answer();
  await expect(page.locator('.kit-saved-link')).toHaveCount(1);
  await expect.poll(async () => {
    const [b, l] = [(await box.boundingBox())!, (await list.boundingBox())!];
    return Math.abs(l.y - (b.y + b.height + 4));
  }).toBeLessThanOrEqual(2);
});
