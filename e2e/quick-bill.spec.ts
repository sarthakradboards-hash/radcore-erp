// The counter quick bill as Odoo-style tiles (RAD-227; BRD AC-01): a walk-in who isn't in the system yet is billed and pays by UPI in
// under a minute; a scanned code adds the item, a tracked unit is picked by its chassis number, a payment is split, and a lost answer
// on Validate never makes a second bill. Every figure to the paisa; the books check ends each test (RAD-95).
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const PLACE = `QB store ${u}`;
const PLAIN = `QB part ${u}`;
const SERIAL = `QB scooter ${u}`;
const BARCODE = `QB${u}0001`;
const CHASSIS = [1, 2].map((n) => `MA2${u}${n}`);

async function api<T>(request: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `QB goods ${u}` });
    const item = (sku: string, name: string, serialised: boolean, barcode: string | null) => api<{ id: string }>(r, 'post', '/items', {
      sku, name, categoryId, hsn: '9503', unit: 'NOS', barcode, serialised, hasChassis: serialised, purchasePrice: '30' });
    const plain = await item(`QP-${u}`, PLAIN, false, BARCODE);
    const scooter = await item(`QS-${u}`, SERIAL, true, null);
    const { id: placeId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `QB-${u}`, name: PLACE, kind: 'store' });
    await receiveStock([
      { itemId: plain.id, qty: '50', rate: '30' },
      { itemId: scooter.id, qty: '2', rate: '30', units: CHASSIS.map((chassisNo) => ({ serialNo: `S${chassisNo}`, chassisNo })) },
    ], placeId, today);
    // A walk-in has no price list of its own, so the shop's default one holds the prices (without a list rate a priced line needs an
    // approval). Only these two items are in it, so no other journey's items are touched.
    const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `QB list ${u}`, taxInclusive: false });
    await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: plain.id, rate: '100.00' }, { itemId: scooter.id, rate: '5000.00' }] });
    await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
    try {
      const o = owner.request;
      const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
      const pending = (await (await o.get(`/api/approvals/price-list?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] };
      const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
      const { versionHash } = (await (await o.get(`/api/approvals/price-list/${request}?input=${q({ id: request })}`)).json()) as { versionHash: string };
      await api(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
    } finally {
      await owner.close();
    }
    await api(r, 'put', '/settings/sales.default_price_list', { value: list.id, reason: 'E2E: the counter default list' });
  } finally {
    await admin.close();
  }
});

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search or scan' });
const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
/** The page at 320 px: nothing sideways, and axe clean. */
async function narrow(page: Page) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
}

/** Opens the counter, picks the place and scans the plain item by its barcode: one line on the ticket, at this rate. */
async function startBill(page: Page, rate: string, qty = '2') {
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  await search(page).fill(BARCODE);
  await search(page).press('Enter');
  const line = page.getByRole('group', { name: PLAIN });
  await expect(line).toBeVisible();
  await line.getByLabel('Quantity').fill(qty);
  await line.getByLabel('Rate before GST').fill(rate);
}

test('AC-01: a walk-in not yet in the system is billed and pays by UPI in under a minute', async ({ page, browser }) => {
  const started = Date.now();
  const name = `Walk-in ${u}`;
  await startBill(page, '100.00');
  // 2 × 100.00 + 5%; payment starts from what the server's preview says is left.
  await expect(fact(page, 'Total')).toHaveText('₹210.00');
  await btn(page, 'Go to payment').click();
  await expect(page.getByRole('heading', { name: 'Payment', exact: true, level: 2 })).toBeFocused();
  const customer = page.getByRole('combobox', { name: 'Named customer' });
  await customer.fill(name);
  await page.getByRole('option', { name: `Create “${name}”` }).click();
  await expect(customer).toHaveValue(name);
  await btn(page, 'Add UPI').click();
  const upi = page.getByRole('group', { name: /^Payment 1: UPI/ });
  await expect(upi.getByLabel('Amount')).toHaveValue('210.00');
  await upi.getByLabel('Paid into').selectOption({ index: 1 });
  await upi.getByLabel('UPI reference (UTR, optional)').fill(`UTR${u}`);
  await btn(page, 'Validate').click();
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible();
  expect(Date.now() - started).toBeLessThan(60_000);
  await expect(fact(page, 'Total')).toHaveText('₹210.00');
  await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  // Click to send: the number typed with +91, a fresh link, and WhatsApp's own address with the message typed in (never opened here).
  const number = (await page.getByRole('heading', { name: /^Bill / }).innerText()).replace('Bill ', '');
  const wa = page.getByRole('region', { name: 'Send the invoice by WhatsApp' });
  await wa.getByLabel('Customer’s mobile number').fill('+91 98765 43210');
  await btn(page, 'Make the WhatsApp link').click();
  const href = (await wa.getByRole('link', { name: /^Open WhatsApp/ }).getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
  const text = decodeURIComponent(href.split('?text=')[1]!);
  expect(text).toContain(number);
  expect(text).toContain('₹210.00');
  expect(page.url()).not.toContain('token');
  // The link opens the invoice for someone who isn't signed in.
  const guest = await browser.newContext();
  try {
    const view = await guest.newPage();
    await view.goto(text.match(/https?:\/\/\S+/)![0]);
    await expect(view.getByText(number).first()).toBeVisible();
  } finally {
    await guest.close();
  }
  await narrow(page);
});

test('scan a tracked unit by its chassis number and split the payment between cash and UPI', async ({ page }) => {
  await startBill(page, '100.00');
  await search(page).fill(`QS-${u}`);
  await search(page).press('Enter');
  const scooter = page.getByRole('group', { name: SERIAL });
  await scooter.getByLabel('Rate before GST').fill('5000.00');
  await scooter.getByRole('checkbox', { name: new RegExp(CHASSIS[0]!) }).check();
  await expect(scooter.getByLabel('Quantity')).toHaveValue('1');
  // A tile for an item already on the ticket adds one more of it.
  await page.getByRole('button', { name: new RegExp(`^${PLAIN} QP-`) }).click();
  await expect(page.getByRole('group', { name: PLAIN }).getByLabel('Quantity')).toHaveValue('3');
  await narrow(page);
  await btn(page, 'Go to payment').click();
  // (5,000.00 + 3 × 100.00) + 5% = 5,565.00
  await btn(page, 'Add cash').click();
  await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('1000.00');
  await btn(page, 'Add UPI').click();
  const upi = page.getByRole('group', { name: /^Payment 2: UPI/ });
  await upi.getByLabel('Amount').fill('4565.00');
  await upi.getByLabel('Paid into').selectOption({ index: 1 });
  await narrow(page);
  await btn(page, 'Validate').click();
  await expect(fact(page, 'Total')).toHaveText('₹5,565.00');
  await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  await expect(fact(page, 'Receipts')).toContainText(',');
});

test('a lost answer on Validate never makes two bills, and a failed refresh keeps the finished bill', async ({ page, pageProblems }) => {
  await startBill(page, '100.00', '1');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Add cash').click();
  await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('105.00');
  let lost = 0;
  let first = '';
  // The first save reaches the server and its answer is dropped; the next click sends the same key.
  await page.route('**/api/sales/quick-bills', async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.continue();
    lost += 1;
    first = ((await (await route.fetch()).json()) as { invoice: { number: string } }).invoice.number;
    return route.abort();
  });
  await btn(page, 'Validate').click();
  await expect.poll(() => lost).toBe(1);
  await expect(btn(page, 'Validate')).toBeVisible();
  await btn(page, 'Validate').click();
  await expect(page.getByRole('heading', { name: `Bill ${first}` })).toBeVisible();
  await page.unroute('**/api/sales/quick-bills');
  // A refresh that fails afterwards never brings the form or its button back.
  let dropped = 0;
  await page.route('**/api/sales/quick-bills/held**', (route) => { dropped += 1; return route.abort(); });
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => dropped, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(page.getByRole('heading', { name: `Bill ${first}` })).toBeVisible();
  await expect(btn(page, 'Validate')).toHaveCount(0);
  await page.unroute('**/api/sales/quick-bills/held**');
  expect(pageProblems.splice(0).filter((p) => !p.includes('net::ERR_FAILED'))).toEqual([]);
});

test('a code that is only part of an item adds nothing and leaves its tile to click', async ({ page }) => {
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  // Part of the SKU (and of the item's name): not a code any item has.
  await search(page).fill(`QP-${u.slice(0, 3)}`);
  await search(page).press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'exactly the code' })).toBeVisible();
  await expect(page.getByRole('group', { name: PLAIN })).toHaveCount(0);
  await page.getByRole('button', { name: new RegExp(`^${PLAIN} QP-`) }).click();
  await expect(page.getByRole('group', { name: PLAIN })).toBeVisible();
});

test('a whole bill by keyboard alone', async ({ page }) => {
  // Every control is reached by focus and pressed with Enter: no mouse.
  const press = async (control: Locator) => { await control.focus(); await page.keyboard.press('Enter'); };
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  await search(page).focus();
  await page.keyboard.type(BARCODE);
  await page.keyboard.press('Enter');
  const line = page.getByRole('group', { name: PLAIN });
  await expect(line.getByLabel('Rate before GST')).toHaveValue('100.00');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await press(btn(page, 'Go to payment'));
  await expect(page.getByRole('heading', { name: 'Payment', exact: true, level: 2 })).toBeFocused();
  await press(btn(page, 'Add cash'));
  await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('105.00');
  await press(btn(page, 'Validate'));
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

// Signed out at first (the file's own person is the admin): the person made here is the one who signs in.
test.describe('without deliveries:write', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('someone who may not write deliveries is told what is missing', async ({ page, baseURL }) => {
    const role = 'quick_no_delivery';
    await seedRole(role, 'E2E quick bill without deliveries', ['session:read', 'sales:write', 'invoices:write']);
    const api = await apiSignIn(baseURL!, (await seedPerson(role)).email);
    await page.context().addCookies((await api.storageState()).cookies);
    await api.dispose();
    await page.goto('/sales/quick-bill');
    await expect(page.getByRole('alert').filter({ hasText: 'deliveries:write' })).toBeVisible();
    await expect(btn(page, 'Go to payment')).toHaveCount(0);
    await expectAccessible(page);
  });
});
