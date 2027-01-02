// New invoice with items (RAD-249): one form for a named customer makes the order, delivery and invoice. A serialised unit and a batch
// item, a part payment; an unpaid one over the credit limit is held, approved and completed from the quick bill's held list; a total that
// moved before the save makes the person look again. The customer has a price list of their own, so no default setting is touched.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const ROLE = 'direct_invoicer';
test.use({ storageState: stateFor(ROLE) });

const u = randomUUID().slice(0, 6).toUpperCase();
const PLACE = `NI store ${u}`;
const PLAIN = `NI part ${u}`;
const SERIAL = `NI scooter ${u}`;
const BUYER = `NI buyer ${u}`;
const NEW_BUYER = `NI newcomer ${u}`;
const CHASSIS = `MA9${u}1`;

const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function api<T>(request: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const res = await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

/** The owner approves the pending request of this kind for the record. */
async function approve(request: APIRequestContext, kind: string, recordId: string) {
  const pending = (await (await request.get(`/api/approvals/${kind}?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] };
  const id = pending.items.find((p) => p.recordId === recordId)!.id;
  const { versionHash } = (await (await request.get(`/api/approvals/${kind}/${id}?input=${q({ id })}`)).json()) as { versionHash: string };
  await api(request, 'post', `/approvals/${kind}/${id}/decision`, { id, decision: 'approve', versionHash });
}

test.beforeAll(async ({ browser, baseURL }) => {
  await seedRole(ROLE, 'E2E direct invoicer', ['session:read', 'items:read', 'stock:read', 'prices:read', 'parties:read', 'parties:write', 'company:read',
    'money_accounts:read', 'locations:read', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'invoices:share']);
  writeFileSync(stateFor(ROLE), JSON.stringify({ cookies: [], origins: [] }));
  const person = await apiSignIn(baseURL!, (await seedPerson(ROLE)).email);
  await person.storageState({ path: stateFor(ROLE) });
  await person.dispose();
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `NI goods ${u}` });
    const item = (sku: string, name: string, serialised: boolean) => api<{ id: string }>(r, 'post', '/items', {
      sku, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised, hasChassis: serialised, purchasePrice: '30' });
    const plain = await item(`NP-${u}`, PLAIN, false);
    const scooter = await item(`NS-${u}`, SERIAL, true);
    const { id: placeId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `NI-${u}`, name: PLACE, kind: 'store' });
    await receiveStock([
      { itemId: plain.id, qty: '20', rate: '30' },
      { itemId: scooter.id, qty: '1', rate: '30', units: [{ serialNo: `S${CHASSIS}`, chassisNo: CHASSIS }] },
    ], placeId, today);
    const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `NI list ${u}`, taxInclusive: false });
    await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: plain.id, rate: '100.00' }, { itemId: scooter.id, rate: '5000.00' }] });
    await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    await approve(owner.request, 'price-list', list.draftId);
    const buyer = await api<{ id: string }>(r, 'post', '/parties', { name: BUYER, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
    await api(r, 'put', `/parties/${buyer.id}/credit`, { id: buyer.id, creditDays: 30, creditLimit: '100000.00', reason: 'E2E: terms' });
    await api(r, 'put', `/sales/party-price-lists/${buyer.id}`, { partyId: buyer.id, priceListId: list.id, reason: 'E2E: the buyer’s list' });
  } finally {
    await admin.close();
    await owner.close();
  }
});

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');

async function open(page: Page) {
  await page.goto('/sales/invoices');
  // An empty list offers it twice, above the list and in it.
  await page.getByRole('link', { name: 'New invoice', exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'New invoice' })).toBeVisible();
}

async function pickCustomer(page: Page, name: string, box = 'Customer') {
  const customer = page.getByRole('combobox', { name: box, exact: true });
  await customer.fill(name);
  await page.getByRole('option', { name, exact: true }).click();
  await expect(customer).toHaveValue(name);
}

/** One of the plain item, from the tiles. */
async function addPlain(page: Page) {
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  await page.getByRole('searchbox', { name: 'Search or scan' }).fill(`NP-${u}`);
  await page.getByRole('button', { name: new RegExp(`^${PLAIN} NP-`) }).click();
  return page.getByRole('group', { name: PLAIN });
}

test('a serialised unit and a batch item, part paid, become an invoice with its delivery and order', async ({ page, browser, baseURL }) => {
  let sent = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sales/quick-bills')) sent += 1; });
  await open(page);
  const line = await addPlain(page);
  await btn(page, 'Save the invoice').click();
  await expect(page.getByText('Choose the customer')).toBeVisible();
  expect(sent).toBe(0);
  await pickCustomer(page, BUYER);
  await expect(line.getByLabel('Rate before GST')).toHaveValue('100.00');
  await line.getByLabel('Quantity').fill('2');
  await page.getByRole('searchbox', { name: 'Search or scan' }).fill(`NS-${u}`);
  await page.getByRole('button', { name: new RegExp(`^${SERIAL} NS-`) }).click();
  const scooter = page.getByRole('group', { name: SERIAL });
  await expect(scooter.getByLabel('Rate before GST')).toHaveValue('5000.00');
  await scooter.getByRole('checkbox', { name: new RegExp(CHASSIS) }).check();
  // (2 × 100.00 + 5,000.00) + 5% = 5,460.00
  await expect(fact(page, 'Total')).toHaveText('₹5,460.00');
  await btn(page, 'Add cash').click();
  await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('1000.00');
  await expect(fact(page, 'Left unpaid')).toHaveText('₹4,460.00');
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
  // By keyboard alone.
  await btn(page, 'Save the invoice').focus();
  // The invoice page is slow to arrive: once saved there is nothing left to press, so it can't be saved twice.
  let arrive = () => {};
  const held = new Promise<void>((resolve) => { arrive = resolve; });
  await page.route(/\/sales\/invoices\/[0-9a-f-]{36}\?_rsc=/, async (route) => { await held; await route.continue(); });
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Invoice \S+ saved\. Opening it/).first()).toBeVisible();
  await expect(btn(page, 'Save the invoice')).toHaveCount(0);
  await page.keyboard.press('Enter');
  arrive();
  await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/);
  expect(sent).toBe(1);
  await expect(btn(page, 'Send')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Print/ }).first()).toBeVisible();
  // Its delivery, and that delivery's order, stand behind it.
  const invoiceId = page.url().split('/').pop()!;
  const invoice = (await (await page.request.get(`/api/sales/invoices/${invoiceId}?input=${q({ id: invoiceId })}`)).json()) as
    { partyId: string; deliveries: { orderId: string }[] };
  expect(invoice.deliveries).toHaveLength(1);
  expect(invoice.deliveries[0]!.orderId).toBeTruthy();
  // One invoice, one delivery and one payment for this customer.
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    for (const list of ['sales/invoices', 'sales/deliveries', 'payments']) {
      const found = (await (await admin.request.get(`/api/${list}?input=${q({ filter: { partyId: invoice.partyId }, limit: 10 })}`)).json()) as { items: unknown[] };
      expect(found.items, list).toHaveLength(1);
    }
  } finally {
    await admin.close();
  }
  // Back goes to the list, not to a filled form.
  await page.goBack();
  await expect(page).toHaveURL(/\/sales\/invoices$/);
  await expect(btn(page, 'Save the invoice')).toHaveCount(0);
});

test('unpaid for a new customer: held, approved and completed from the held list', async ({ page, browser, baseURL, request, pageProblems }) => {
  await open(page);
  const customer = page.getByRole('combobox', { name: 'Customer', exact: true });
  await customer.fill(NEW_BUYER);
  await page.getByRole('option', { name: `Create “${NEW_BUYER}”` }).click();
  await page.getByRole('button', { name: 'Add customer' }).click();
  await expect(customer).toHaveValue(NEW_BUYER);
  const line = await addPlain(page);
  await line.getByLabel('Rate before GST').fill('100.00');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await page.getByRole('radio', { name: /hold/i }).check();
  await btn(page, 'Hold for approval').click();
  // The notice on the page is seen; only the toast says it to a screen reader.
  await expect(page.locator('#main .admin-notice')).toContainText('Invoice held for approval.');
  await expect(page.getByRole('status').filter({ hasText: 'held for approval' })).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  const held = (await (await request.get(`/api/sales/quick-bills/held?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { orderId: string; partyName: string }[] };
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    await approve(owner.request, 'sales-order-override', held.items.find((h) => h.partyName === NEW_BUYER)!.orderId);
  } finally {
    await owner.close();
  }
  await page.goto('/sales/quick-bill');
  await page.getByRole('button', { name: `Complete the bill for ${NEW_BUYER}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Complete the bill' }).click();
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible();
  await expect(fact(page, 'Left unpaid')).toHaveText('₹105.00');
  expect(pageProblems.splice(0).filter((p) => !p.startsWith('HTTP 422: POST'))).toEqual([]);
});

test('a total that moved before the save waits for another look', async ({ page }) => {
  await open(page);
  await pickCustomer(page, BUYER);
  const line = await addPlain(page);
  await expect(line.getByLabel('Rate before GST')).toHaveValue('100.00');
  await btn(page, 'Add cash').click();
  await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('105.00');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  let saves = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sales/quick-bills')) saves += 1; });
  // The last preview before the save answers with another total, as when a tax rate changed meanwhile.
  await page.route('**/api/sales/quick-bills/preview**', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()) as object, total: '110.00' } });
  });
  await btn(page, 'Save the invoice').click();
  await expect(page.getByRole('alert').filter({ hasText: '₹110.00' })).toBeVisible();
  expect(saves).toBe(0);
});

test('a payment is never filled from a total the bill no longer has', async ({ page }) => {
  await open(page);
  await pickCustomer(page, BUYER);
  const line = await addPlain(page);
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await page.route('**/api/sales/quick-bills/preview**', () => {}); // never answered
  const amount = (n: number) => page.getByRole('group', { name: new RegExp(`^Payment ${n}:`) }).getByLabel('Amount');
  await line.getByLabel('Rate before GST').fill('500.00');
  await expect(page.locator('.bill-total')).toContainText('—');
  await btn(page, 'Add cash').click();
  await expect(amount(1)).toHaveValue('');
  await page.getByRole('button', { name: /^Remove NI part/ }).click();
  await btn(page, 'Add cash').click();
  await expect(amount(2)).toHaveValue('');
});

/** A short screen, as with a phone's keyboard open: nothing reached by Tab, from the first field down to Save, is behind the bar. */
async function tabsClear(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 360 });
  await page.getByLabel('Goods leave from').focus();
  // Every field comes before Save, so reaching it proves they were all passed.
  const save = btn(page, 'Save the invoice');
  for (let i = 0; i < 40 && !(await save.evaluate((el) => el === document.activeElement)); i += 1) {
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate(() => {
      const at = document.activeElement!;
      const bar = document.querySelector('.kit-save-bar')!;
      const [a, b] = [at.getBoundingClientRect(), bar.getBoundingClientRect()];
      return bar.contains(at) || a.bottom <= b.top || a.right <= b.left || a.left >= b.right ? '' : at.outerHTML.slice(0, 80);
    })).toBe('');
  }
  await expect(save).toBeFocused();
  await page.setViewportSize(size);
}

test('the save button stays put when the figures arrive, at desktop width and 320 px', async ({ page }) => {
  let release = () => {};
  let held = Promise.resolve();
  await page.route('**/api/sales/quick-bills/preview**', async (route) => { await held; await route.continue(); });
  // Changes the bill, holds its figures back, and checks `name` is where it was once they show.
  async function stays(name: string, change: () => Promise<unknown>, arrived: Locator) {
    held = new Promise<void>((resolve) => { release = resolve; });
    await change();
    await expect(page.getByText('Working out the bill…')).toBeVisible();
    const before = await btn(page, name).boundingBox();
    release();
    await expect(arrived).toBeVisible();
    expect(await btn(page, name).boundingBox()).toEqual(before);
  }
  for (const size of [page.viewportSize()!, { width: 320, height: 640 }]) {
    await page.setViewportSize(size);
    await open(page);
    await expect(page.getByRole('navigation', { name: 'You are here' })).toContainText('New invoice');
    await expect(btn(page, 'Save the invoice')).toBeVisible();
    await pickCustomer(page, BUYER);
    await stays('Save the invoice', () => addPlain(page), fact(page, 'Total'));
    await tabsClear(page);
    await page.goto('/sales/quick-bill');
    await stays('Go to payment', async () => (await addPlain(page)).getByLabel('Rate before GST').fill('100.00'), fact(page, 'Total'));
    await btn(page, 'Go to payment').click();
    await expect(fact(page, 'Left unpaid')).toHaveText('₹105.00');
    await stays('Validate', async () => {
      await btn(page, 'Add cash').click();
      await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('105.00');
    }, fact(page, 'Left unpaid').filter({ hasText: '₹0.00' }));
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test('a payment row without an amount keeps the total, and saving names it instead of dropping it', async ({ page }) => {
  let saves = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sales/quick-bills')) saves += 1; });
  await open(page);
  await pickCustomer(page, BUYER);
  await (await addPlain(page)).getByLabel('Rate before GST').fill('100.00');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await btn(page, 'Add cash').click();
  const amount = page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount');
  await amount.fill('');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await amount.fill('200');
  await expect(page.getByText('₹95.00 more than the bill', { exact: true })).toBeVisible();
  await amount.fill('');
  await btn(page, 'Save the invoice').click();
  await expect(amount).toBeFocused();
  await expect(page.getByText('Enter an amount more than zero, with up to 2 decimals')).toBeVisible();
  expect(saves).toBe(0);
});

test('a second press of "Go to payment" never saves the bill', async ({ page }) => {
  let saves = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sales/quick-bills')) saves += 1; });
  // Never answered: only the press is counted, so no bill is made.
  await page.route('**/api/sales/quick-bills', () => {});
  const payment = page.getByRole('heading', { name: 'Payment', exact: true, level: 2 });
  await page.goto('/sales/quick-bill');
  await (await addPlain(page)).getByLabel('Rate before GST').fill('100.00');
  await pickCustomer(page, BUYER, 'Named customer');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Back to the items').click();
  // Held long enough for the step to change between the two presses.
  await btn(page, 'Go to payment').dblclick({ delay: 100 });
  await expect(payment).toBeFocused();
  await expect(btn(page, 'Validate')).toBeEnabled();
  await btn(page, 'Back to the items').click();
  // Three presses, the same.
  await btn(page, 'Go to payment').click({ clickCount: 3, delay: 100 });
  await expect(payment).toBeFocused();
  await expect(btn(page, 'Validate')).toBeEnabled();
  await btn(page, 'Back to the items').click();
  // A repeated Enter, the same.
  await btn(page, 'Go to payment').focus();
  await page.keyboard.press('Enter');
  await expect(payment).toBeFocused();
  await page.keyboard.press('Enter');
  expect(saves).toBe(0);
  await btn(page, 'Validate').click();
  await expect.poll(() => saves).toBe(1);
});

// RAD-255: sent goods are taxed by the state they go to, handed-over ones at the shop.
for (const [where, state, tax] of [['in the shop’s state', '27', 'CGST'], ['in another state', '29', 'IGST']] as const) {
  test(`goods sent ${where} are taxed there, with their courier and due date`, async ({ page }) => {
    await open(page);
    await pickCustomer(page, BUYER);
    await addPlain(page);
    await page.getByRole('radio', { name: 'Sent to the customer' }).check();
    const to = page.getByRole('group', { name: 'Ship to' });
    await to.getByLabel('Deliver to').fill('Site office');
    await to.getByLabel('Delivery address').fill('3 Station Road');
    await to.getByLabel('Delivery state').selectOption(state);
    await page.getByLabel('Courier (if sent with one)').fill('Blue Dart');
    const today = indiaDate(new Date());
    // Half a date reads as empty: refused on the box, not posted on the default date.
    await page.getByLabel('Due date').pressSequentially('1');
    await btn(page, 'Save the invoice').click();
    await expect(page.getByText('Type the whole date, or leave the box empty.')).toBeVisible();
    await page.getByLabel('Due date').fill(today);
    await expect(fact(page, 'Total')).toHaveText('₹105.00');
    await expect(fact(page, tax)).toHaveText(tax === 'CGST' ? '₹2.50' : '₹5.00');
    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await expectAccessible(page);
    await page.setViewportSize(wide);
    await btn(page, 'Save the invoice').click();
    await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/);
    await expect(fact(page, 'Due date')).toHaveText(formatDate(today));
    await expect(fact(page, 'CGST')).toHaveText(tax === 'CGST' ? '₹2.50' : '₹0.00');
    await expect(fact(page, 'IGST')).toHaveText(tax === 'IGST' ? '₹5.00' : '₹0.00');
  });
}
