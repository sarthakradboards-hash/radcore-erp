// The counter quick bill as Odoo-style tiles (RAD-227; BRD AC-01): a walk-in who isn't in the system yet is billed and pays by UPI in
// under a minute; a scanned code adds the item, a tracked unit is picked by its chassis number, a payment is split, and a lost answer
// on Validate never makes a second bill. Every figure to the paisa; the books check ends each test (RAD-95).
import { randomInt, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

// A person of its own, with a counter's keys: every screen here asks the API for a great deal, and the admin's 600 requests a minute are shared
// by every spec running beside this one (a 429 in their beforeAll). The admin only seeds, and the owner approves the price list below.
const COUNTER = 'quick_counter';
test.use({ storageState: stateFor(COUNTER) });

const u = randomUUID().slice(0, 6).toUpperCase();
const PLACE = `QB store ${u}`;
const PLAIN = `QB part ${u}`;
const SERIAL = `QB scooter ${u}`;
const DEALER = `QB dealer ${u}`;
const BARCODE = `QB${u}0001`;
const PHONE = `98${String(Date.now()).slice(-8)}`;
const CHASSIS = [1, 2, 3].map((n) => `MA2${u}${n}`);

let plainId = '';
let scooterId = '';
let placeId = '';

async function api<T>(request: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  await seedRole(COUNTER, 'E2E quick bill counter', ['session:read', 'items:read', 'stock:read', 'prices:read', 'parties:read', 'parties:write', 'company:read',
    'money_accounts:read', 'locations:read', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'invoices:share', 'receipts:print',
    // The walk-in journey (RAD-129) starts on the walk-in form, which looks a number up.
    'leads:write', 'parties:contact']);
  // The file the tests' contexts read must exist before the first request context is made, even empty.
  writeFileSync(stateFor(COUNTER), JSON.stringify({ cookies: [], origins: [] }));
  const person = await apiSignIn(baseURL!, (await seedPerson(COUNTER)).email);
  await person.storageState({ path: stateFor(COUNTER) });
  await person.dispose();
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
    ({ id: placeId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `QB-${u}`, name: PLACE, kind: 'store' }));
    scooterId = scooter.id;
    plainId = plain.id;
    await receiveStock([
      { itemId: plain.id, qty: '50', rate: '30' },
      { itemId: scooter.id, qty: '3', rate: '30', units: CHASSIS.map((chassisNo) => ({ serialNo: `S${chassisNo}`, chassisNo })) },
    ], placeId, today);
    // A walk-in has no price list of its own, so the shop's default one holds the prices (without a list rate a priced line needs an
    // approval). Only these two items are in it, so no other journey's items are touched.
    const approved = async (name: string, rates: [string, string][]) => {
      const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name, taxInclusive: false });
      await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: rates.map(([itemId, rate]) => ({ itemId, rate })) });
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
      return list.id;
    };
    const list = await approved(`QB list ${u}`, [[plain.id, '100.00'], [scooter.id, '5000.00']]);
    // A dealer with rates of their own, for choosing a customer after the lines are on the ticket.
    const dealer = await api<{ id: string }>(r, 'post', '/parties', { name: DEALER, kinds: ['dealer'], gstin: null, pan: null, composition: false, stateCode: '27',
      phone: PHONE, email: null, addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' });
    const dealers = await approved(`QB dealer list ${u}`, [[plain.id, '80.00'], [scooter.id, '4000.00']]);
    const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
    try {
      await api(owner.request, 'put', `/sales/party-price-lists/${dealer.id}`, { partyId: dealer.id, priceListId: dealers, reason: 'E2E: the dealer’s list' });
    } finally {
      await owner.close();
    }
    await api(r, 'put', '/settings/sales.default_price_list', { value: list, reason: 'E2E: the counter default list' });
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
  // The list's rate fills the box once it is read; typing over it before then races that fill.
  await expect(line.getByLabel('Rate before GST')).toHaveValue('100.00');
  await line.getByLabel('Rate before GST').fill(rate);
}

test('AC-01: a walk-in not yet in the system is billed and pays by UPI in under a minute', async ({ page, browser }) => {
  const started = Date.now();
  const name = `Walk-in ${u}`;
  await startBill(page, '100.00');
  // 2 × 100.00 + 5%; payment starts from what the server's preview says is left.
  await expect(fact(page, 'Total')).toHaveText('₹210.00');
  const customer = page.getByRole('combobox', { name: 'Named customer' });
  await customer.fill(name);
  await page.getByRole('option', { name: `Create “${name}”` }).click();
  await btn(page, 'Add customer').click();
  await expect(customer).toHaveValue(name);
  await btn(page, 'Go to payment').click();
  await expect(page.getByRole('heading', { name: 'Payment', exact: true, level: 2 })).toBeFocused();
  await btn(page, 'Add UPI').click();
  const upi = page.getByRole('group', { name: /^Payment 1: UPI/ });
  await expect(upi.getByLabel('Amount')).toHaveValue('210.00');
  await upi.getByLabel('Paid into').selectOption({ index: 1 });
  await upi.getByLabel('UPI reference', { exact: true }).fill(`UTR${u}`);
  await btn(page, 'Validate').click();
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible();
  expect(Date.now() - started).toBeLessThan(60_000);
  await expect(fact(page, 'Total')).toHaveText('₹210.00');
  await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  // The next bill starts where the next scan goes.
  await btn(page, 'Start another bill').click();
  await expect(search(page)).toBeFocused();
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

// Flow 1, RAD-129: from the phone number on the walk-in form to the printed invoice, timed against the 2-minute goal. It lives here, not in a
// file of its own, so it shares this file's worker and its price list: both set `sales.default_price_list`, and two files could run together.
const GOAL_SECONDS = 120;
test('flow 1: a walk-in buys at the counter, from the phone number to the printed invoice in under 2 minutes', async ({ page }) => {
  const seen: string[] = [];
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) seen.push(f.url()); });
  let steps = 0;
  const step = () => { steps += 1; };
  await page.goto('/crm/walk-in');
  const phone = `9${String(randomInt(100_000_000, 999_999_999))}`;
  const started = Date.now();
  await page.getByLabel('Phone number').fill(phone); step();
  await page.getByLabel('Buying now: open the quick bill').check(); step();
  await page.getByRole('button', { name: 'Open the quick bill' }).click(); step();
  await expect(page).toHaveURL(/\/sales\/quick-bill$/);
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE }); step();
  await search(page).fill(BARCODE);
  await search(page).press('Enter'); step();
  const line = page.getByRole('group', { name: PLAIN });
  // The rate comes from the price list and the total from the server's preview, which payment starts from: nothing to type.
  await expect(line.getByLabel('Rate before GST')).toHaveValue('100.00');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await expect(page.getByLabel('Find by mobile number')).toHaveValue(phone);
  await btn(page, 'Go to payment').click(); step();
  await btn(page, 'Add cash').click(); step();
  await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('105.00');
  await btn(page, 'Validate').click(); step();
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible();
  // The printout: the server's PDF for the invoice, opened in its own tab.
  const pdf = page.waitForResponse((r) => /\/sales\/invoices\/[^/]+\/pdf/.test(r.url()));
  await btn(page, 'Print the invoice (80 mm roll)').click(); step();
  const printed = await pdf;
  expect(printed.status()).toBe(200);
  expect(printed.headers()['content-type']).toContain('application/pdf');
  const seconds = Math.round((Date.now() - started) / 1000);
  test.info().annotations.push({ type: 'steps', description: String(steps) }, { type: 'seconds', description: String(seconds) });
  console.log(`RAD-129: ${steps} steps, ${seconds} s from the phone number to the printed invoice (goal ${GOAL_SECONDS} s)`);
  expect(seconds).toBeLessThan(GOAL_SECONDS);
  expect(seen.filter((a) => a.includes(phone))).toEqual([]);
  // The books check (RAD-95) ends the test, as it ends every journey.
});

test('two customers with one number are both offered, and the one pressed is billed (D-072)', async ({ page }) => {
  const phone = `97${String(Date.now()).slice(-8)}`;
  for (const [name, city] of [[`Asha ${u}`, 'Pune'], [`Bela ${u}`, 'Nashik']]) {
    await api(page.request, 'post', '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27',
      phone, email: null, addressLine1: null, addressLine2: null, city, pincode: null });
  }
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Find by mobile number').fill(phone);
  await expect(page.getByText(`A customer with this number exists: Asha ${u}, Pune.`)).toBeVisible();
  await page.getByRole('button', { name: 'Use this customer', description: new RegExp(`Bela ${u}, Nashik`) }).click();
  await expect(page.getByRole('combobox', { name: 'Named customer' })).toHaveValue(`Bela ${u}`);
});

test('a merged record’s number offers the customer kept (D-073)', async ({ page, browser, baseURL }) => {
  const [kept, twice] = [`96${String(Date.now()).slice(-8)}`, `95${String(Date.now()).slice(-8)}`];
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const add = (name: string, phone: string) => api<{ id: string }>(admin.request, 'post', '/parties', { name, kinds: ['customer'], gstin: null,
      pan: null, composition: false, stateCode: '27', phone, email: null, addressLine1: null, addressLine2: null, city: 'Pune', pincode: null });
    const into = (await add(`Kept ${u}`, kept)).id;
    const { id } = await add(`Twice ${u}`, twice);
    await api(admin.request, 'put', `/parties/${id}/merge`, { id, into, reason: 'Entered twice' });
  } finally {
    await admin.close();
  }
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Find by mobile number').fill(twice);
  await expect(page.getByText(`A customer with this number exists: Kept ${u}, Pune.`)).toBeVisible();
  await page.getByRole('button', { name: 'Use this customer' }).click();
  await expect(page.getByRole('combobox', { name: 'Named customer' })).toHaveValue(`Kept ${u}`);
});

test('choosing the customer after the lines are on the ticket never overwrites a rate the cashier typed', async ({ page }) => {
  await startBill(page, '90.00');
  const rate = page.getByRole('group', { name: PLAIN }).getByLabel('Rate before GST');
  const customer = page.getByRole('combobox', { name: 'Named customer' });
  await customer.fill(`Rate ${u}`);
  await page.getByRole('option', { name: `Create “Rate ${u}”` }).click();
  await btn(page, 'Add customer').click();
  await expect(customer).toHaveValue(`Rate ${u}`);
  await expect(rate).toHaveValue('90.00');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Back to the items').click();
  await btn(page, 'Use the Counter customer instead').click();
  await expect(rate).toHaveValue('90.00');
});

test('a customer chosen after a round trip to payment reprices the list rate, and a typed rate stays; only rates are sent', async ({ page }) => {
  const sent: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/sales/quick-bills')) sent.push(r.postData() ?? ''); });
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  await search(page).fill(BARCODE);
  await search(page).press('Enter');
  const atList = page.getByRole('group', { name: PLAIN }).getByLabel('Rate before GST');
  await expect(atList).toHaveValue('100.00');
  await search(page).fill(`QS-${u}`);
  await search(page).press('Enter');
  const scooter = page.getByRole('group', { name: SERIAL });
  await expect(scooter.getByLabel('Rate before GST')).toHaveValue('5000.00');
  await scooter.getByLabel('Rate before GST').fill('4500.00');
  await scooter.getByRole('checkbox', { name: new RegExp(CHASSIS[2]!) }).check();
  await btn(page, 'Go to payment').click();
  await btn(page, 'Back to the items').click();
  const customer = page.getByRole('combobox', { name: 'Named customer' });
  await customer.fill(DEALER);
  await page.getByRole('option', { name: DEALER, exact: true }).click();
  await expect(atList).toHaveValue('80.00');
  await expect(scooter.getByLabel('Rate before GST')).toHaveValue('4500.00');
  await expect.poll(() => sent.some((b) => b.includes('"80.00"'))).toBe(true);
  expect(sent.filter((b) => b.includes('filled'))).toEqual([]);
});

test.describe('as someone who may leave the Counter customer a balance', () => {
  test.use({ storageState: stateFor('admin') });
  test('the payment step says who is billed, and a customer picked by mobile there goes back to the items at their rate', async ({ page }) => {
    await page.goto('/sales/quick-bill');
    await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
    await search(page).fill(BARCODE);
    await search(page).press('Enter');
    const atList = page.getByRole('group', { name: PLAIN }).getByLabel('Rate before GST');
    await expect(atList).toHaveValue('100.00');
    await btn(page, 'Go to payment').click();
    await expect(page.getByText('Billed to the Counter customer')).toBeVisible();
    // Typing an amount has the figures read again: the hold choice stands through it.
    const read = (amount: string) => page.waitForResponse((r) => r.url().includes('/sales/quick-bills/preview') && (r.request().postData() ?? '').includes(`"${amount}"`));
    await btn(page, 'Add cash').click();
    const amount = page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount');
    const first = read('10.00');
    await amount.fill('10.00');
    await first;
    const hold = page.getByRole('radio', { name: 'Hold it for approval, then complete' });
    await hold.check();
    const second = read('20.00');
    await amount.fill('20.00');
    await second;
    await expect(hold).toBeChecked();
    await page.getByRole('group', { name: 'A walk-in who leaves a balance' }).getByLabel('Mobile number').fill(PHONE);
    await btn(page, 'Use this customer').click();
    await expect(page.getByRole('combobox', { name: 'Named customer' })).toHaveValue(DEALER);
    await expect(atList).toHaveValue('80.00');
    await btn(page, 'Go to payment').click();
    await expect(page.getByText(`Billed to ${DEALER}`)).toBeVisible();
  });
  test('a balance refused at Validate is said once, and paying it brings Validate back', async ({ page, pageProblems }) => {
    await startBill(page, '100.00', '1');
    await btn(page, 'Go to payment').click();
    await btn(page, 'Add cash').click();
    const amount = page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount');
    await amount.fill('10.00');
    await expect(fact(page, 'Left unpaid')).toHaveText('₹95.00');
    await btn(page, 'Validate').click();
    const said = page.getByRole('alert').filter({ hasText: 'pays the whole bill' });
    await expect(said).toBeVisible();
    await expect(said).not.toContainText('in all');
    await amount.fill('105.00');
    await expect(btn(page, 'Validate')).toBeVisible();
    expect(pageProblems.splice(0).filter((p) => !p.startsWith('HTTP 422: POST'))).toEqual([]); // the refusal above is meant
  });
});

test('a page that changes height does not take back someone who has scrolled away from the box', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await startBill(page, '100.00');
  const rate = page.getByRole('group', { name: PLAIN }).getByLabel('Rate before GST');
  const grow = () => page.evaluate(() => {
    const more = document.createElement('div');
    more.style.blockSize = '1500px';
    document.querySelector('.bill')!.append(more);
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  await rate.focus();
  await grow(); // room to scroll the box off the screen
  await page.mouse.move(180, 300);
  await page.mouse.wheel(0, 3000);
  await expect(rate).not.toBeInViewport();
  const at = await page.evaluate(() => scrollY);
  await grow();
  expect(await page.evaluate(() => scrollY)).toBe(at);
});

for (const width of [1366, 390]) {
  test(`at ${width} a second payment added straight after the first takes what is still left`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await startBill(page, '100.00', '1');
    await btn(page, 'Go to payment').click();
    await btn(page, 'Add cash').click();
    const cash = page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount');
    await expect(cash).toHaveValue('105.00');
    await cash.fill('10.00');
    await btn(page, 'Add UPI').click(); // before the figures are read again
    await expect(page.getByRole('group', { name: /^Payment 2:/ }).getByLabel('Amount')).toHaveValue('95.00');
    await btn(page, 'Add card').click();
    await expect(page.getByRole('group', { name: /^Payment 3:/ }).getByLabel('Amount')).toHaveValue('');
  });
}

for (const width of [320, 390, 1366]) test(`at ${width} the account a UPI payment goes into reads whole`, async ({ page }) => {
  await page.setViewportSize({ width, height: 640 });
  await startBill(page, '100.00', '1');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Add UPI').click();
  const short = await page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Paid into').evaluate((list: HTMLSelectElement) => {
    // What the list needs to show its chosen words, against what it has.
    const whole = list.cloneNode(false) as HTMLSelectElement;
    whole.append(list.selectedOptions[0]!.cloneNode(true));
    whole.style.cssText = 'position:absolute;inline-size:max-content;max-inline-size:none';
    list.parentElement!.append(whole);
    const need = whole.getBoundingClientRect().width;
    whole.remove();
    return Math.ceil(need - list.getBoundingClientRect().width);
  });
  expect(short).toBeLessThanOrEqual(0);
});

test('a payment added while a changed bill is being worked out is filled when the total arrives, never before', async ({ page }) => {
  await startBill(page, '100.00', '1');
  await btn(page, 'Go to payment').click();
  await expect(page.locator('.bill-total')).toContainText('105.00');
  await btn(page, 'Back to the items').click();
  let answer = () => {};
  const held = new Promise<void>((done) => { answer = done; });
  await page.route('**/api/sales/quick-bills/preview**', async (route) => { await held; await route.continue(); });
  await page.getByLabel('Rate before GST').fill('500.00');
  await btn(page, 'Go to payment').click();
  await expect(page.locator('.bill-total')).toContainText('—');
  await btn(page, 'Add cash').click();
  const amount = page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount');
  await expect(amount).toHaveValue('');
  answer();
  await expect(amount).toHaveValue('525.00');
});

// quick-bill is not one of the WebKit project's files, so this one opens WebKit itself and keeps this file's seed.
test('in WebKit a ticket line’s remove button covers no other control, and a large amount is not cut on a phone', async ({ playwright, baseURL }) => {
  const webkit = await playwright.webkit.launch();
  const page = await (await webkit.newContext({ storageState: stateFor('admin'), baseURL: baseURL!, viewport: { width: 360, height: 740 } })).newPage();
  try {
  await startBill(page, '100.00');
  const covered = await page.getByRole('group', { name: PLAIN }).evaluate((line) => {
    const x = line.querySelector('.bill-x')!.getBoundingClientRect();
    return [...line.querySelectorAll('input, select, label')].filter((o) => {
      const r = o.getBoundingClientRect();
      return r.width > 1 && x.left < r.right && r.left < x.right && x.top < r.bottom && r.top < x.bottom;
    }).map((o) => o.textContent || o.getAttribute('name'));
  });
  expect(covered).toEqual([]);
  await page.setViewportSize({ width: 320, height: 640 });
  // A large rate is read whole on the narrowest phone.
  const rate = page.getByRole('group', { name: PLAIN }).getByLabel('Rate before GST');
  await rate.fill('1234567.89');
  expect(await rate.evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(0);
  // A box on screen but behind the bar is brought clear when it gets the cursor.
  await rate.evaluate((n) => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollBy(0, n.getBoundingClientRect().bottom - window.innerHeight + 4); });
  await rate.focus();
  // The box is brought clear a frame after it takes the cursor (keepInView), so the measure is polled, here and below.
  await expect.poll(() => rate.evaluate((n) => n.getBoundingClientRect().bottom - document.querySelector('.kit-save-bar')!.getBoundingClientRect().top)).toBeLessThanOrEqual(1);
  // A box that has the cursor is not left behind the bar at the foot, on a ticket longer than the screen.
  await search(page).fill(`QS-${u}`);
  await search(page).press('Enter');
  await expect(page.getByRole('group', { name: SERIAL })).toBeVisible();
  // Payment is reached only once the tracked line names its unit.
  await page.getByRole('group', { name: SERIAL }).getByRole('checkbox').first().check();
  for (const box of await page.locator('.bill-body').locator('input, button').all()) {
    if (!(await box.isVisible())) continue;
    await box.focus();
    await expect.poll(() => box.evaluate((n) => {
      const r = n.getBoundingClientRect(), bar = document.querySelector('.kit-save-bar')!.getBoundingClientRect();
      return r.bottom > bar.top + 1 && r.top < bar.bottom ? Math.round(r.bottom - bar.top) : 0;
    }), { message: `behind the bar: ${await box.evaluate((n) => n.outerHTML.slice(0, 120))}` }).toBe(0);
  }
  await btn(page, 'Go to payment').click();
  await btn(page, 'Add cash').click();
  const amount = page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount');
  await amount.fill('1000000.00');
  expect(await amount.evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(0);
  // Taking a line away leaves the cursor on the next one, or the search box, never on the page.
  await btn(page, 'Back to the items').click();
  await btn(page, `Remove ${PLAIN}`).click();
  await expect(page.getByRole('group', { name: SERIAL }).getByLabel('Quantity')).toBeFocused();
  await btn(page, `Remove ${SERIAL}`).click();
  await expect(search(page)).toBeFocused();
  } finally {
    await webkit.close();
  }
});

test('scan a tracked unit by its chassis number and split the payment between cash and UPI', async ({ page }) => {
  await startBill(page, '100.00');
  await search(page).fill(`QS-${u}`);
  await search(page).press('Enter');
  const scooter = page.getByRole('group', { name: SERIAL });
  await scooter.getByLabel('Rate before GST').fill('5000.00');
  await scooter.getByRole('checkbox', { name: new RegExp(CHASSIS[0]!) }).check();
  await expect(scooter.getByLabel('Quantity')).toHaveValue('1');
  // A tile for an item already on the ticket adds one more of it (the box narrows the tiles to it: a database that has run before holds many).
  await search(page).fill(`QP-${u}`);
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

test('a lost answer on Validate never makes two bills, and a failed refresh keeps the finished bill', async ({ page }) => {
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
    return route.abort('aborted');
  });
  await btn(page, 'Validate').click();
  await expect.poll(() => lost).toBe(1);
  await expect(btn(page, 'Validate')).toBeVisible();
  await btn(page, 'Validate').click();
  await expect(page.getByRole('heading', { name: `Bill ${first}` })).toBeVisible();
  await page.unroute('**/api/sales/quick-bills');
  // A refresh that fails afterwards never brings the form or its button back.
  let dropped = 0;
  await page.route('**/api/sales/quick-bills/held**', (route) => { dropped += 1; return route.abort('aborted'); });
  // Sent again until it counts: one that lands while the list is still being read starts no new request.
  await expect.poll(async () => { await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); return dropped; }, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(page.getByRole('heading', { name: `Bill ${first}` })).toBeVisible();
  await expect(btn(page, 'Validate')).toHaveCount(0);
  await page.unroute('**/api/sales/quick-bills/held**');
});

test('a code that is only part of an item adds nothing and leaves its tile to click', async ({ page }) => {
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  // Part of the SKU (and of the item's name): not a code any item has.
  await search(page).fill(`QP-${u.slice(0, 3)}`);
  await search(page).press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing added for' })).toBeVisible();
  await expect(page.getByRole('group', { name: PLAIN })).toHaveCount(0);
  await page.getByRole('button', { name: new RegExp(`^${PLAIN} QP-`) }).click();
  await expect(page.getByRole('group', { name: PLAIN })).toBeVisible();
});

test('the search box has the focus, and a typed name with one tile left is added by Enter, a part of a code is not', async ({ page }) => {
  await page.goto('/sales/quick-bill');
  await expect(search(page)).toBeFocused();
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  const tile = page.getByRole('button', { name: new RegExp(`^${PLAIN} QP-`) });
  const onlyTile = () => expect(page.getByRole('list').filter({ has: tile }).getByRole('button')).toHaveCount(1);
  await search(page).pressSequentially(PLAIN);
  await onlyTile();
  await search(page).press('Enter');
  await expect(page.getByRole('group', { name: PLAIN }).getByLabel('Quantity')).toHaveValue('1');
  // A part of the code adds nothing, typed with a pause or sent twice over as a scanner does.
  await search(page).pressSequentially(`QP-${u.slice(0, 3)}`);
  await onlyTile();
  await search(page).press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing added for' })).toBeVisible();
  await search(page).fill(`QP-${u.slice(0, 3)}`);
  await search(page).press('Enter');
  await expect(page.getByRole('group', { name: PLAIN }).getByLabel('Quantity')).toHaveValue('1');
  // Past the tiles by keyboard.
  await page.getByRole('link', { name: 'Skip to the ticket' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Ticket', level: 2 })).toBeFocused();
});

test('three scans with no pause between them all count, in order, the third a repeat', async ({ page }) => {
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  for (const code of [BARCODE, `QS-${u}`, BARCODE]) {
    await search(page).fill(code);
    await search(page).press('Enter');
  }
  await expect(page.getByRole('group', { name: PLAIN }).getByLabel('Quantity')).toHaveValue('2');
  await expect(page.getByRole('group', { name: SERIAL })).toBeVisible();
});

// A real scanner types wherever the focus is: the scan box is focused once and nothing but the keyboard is used after, so a scan that moved
// focus into the new line's Quantity would take the next code there.
for (const [how, wait] of [['with no pause', false], ['waiting for each line to appear', true]] as const) {
  test(`scans typed by keyboard alone ${how} keep the focus in the scan box`, async ({ page }) => {
    await page.goto('/sales/quick-bill');
    await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
    await search(page).focus();
    const scan = async (code: string) => { await page.keyboard.type(code); await page.keyboard.press('Enter'); };
    await scan(BARCODE);
    if (wait) await expect(page.getByRole('group', { name: PLAIN })).toBeVisible();
    await scan(`QS-${u}`);
    if (wait) await expect(page.getByRole('group', { name: SERIAL })).toBeVisible();
    await scan(BARCODE);
    await expect(page.getByRole('group', { name: SERIAL })).toBeVisible();
    await expect(page.getByRole('group', { name: PLAIN }).getByLabel('Quantity')).toHaveValue('2');
    await expect(search(page)).toBeFocused();
    await expect(search(page)).toHaveValue('');
    await expect(page.getByRole('heading', { name: 'Items', exact: true, level: 2 })).toBeVisible();
  });
}

test('an unknown code does not spoil the next scan', async ({ page }) => {
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  await search(page).focus();
  await page.keyboard.type(`NOPE${u}`);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing added for' })).toBeVisible();
  await expect(search(page)).toHaveValue(`NOPE${u}`);
  await page.keyboard.type(BARCODE);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: PLAIN })).toBeVisible();
  await expect(page.getByRole('group', { name: PLAIN }).getByLabel('Quantity')).toHaveValue('1');
});

test('a quantity of 0 or none is said on its line, and the bill stays on the items', async ({ page, pageProblems }) => {
  await startBill(page, '100.00', '0');
  const quantity = page.getByRole('group', { name: PLAIN }).getByLabel('Quantity');
  await btn(page, 'Go to payment').click();
  await expect(page.getByText('Enter a quantity of more than 0')).toBeVisible();
  await quantity.fill('');
  await btn(page, 'Go to payment').click();
  await expect(page.getByText('Enter a quantity with up to 3 decimals')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Items', exact: true, level: 2 })).toBeVisible();
  // More than is here is said on the line at once, and a part of one once the preview has refused it (D-061).
  await quantity.fill('60');
  await expect(page.getByRole('group', { name: PLAIN }).getByText(/short: there isn’t enough here/)).toBeVisible();
  await quantity.fill('1.5');
  await expect(page.getByRole('alert').filter({ hasText: 'more decimal places' })).toBeVisible();
  await btn(page, 'Go to payment').click();
  await expect(page.getByRole('group', { name: PLAIN }).getByText(/counted whole/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Items', exact: true, level: 2 })).toBeVisible();
  await quantity.fill('1');
  await btn(page, 'Go to payment').click();
  await expect(page.getByRole('heading', { name: 'Payment', exact: true, level: 2 })).toBeFocused();
  expect(pageProblems.splice(0).filter((p) => !p.startsWith('HTTP 422: POST'))).toEqual([]); // the 1.5 refusal is meant
});

test('a press that only moves to payment saves nothing, so it can be made again', async ({ page }) => {
  await startBill(page, '100', '1');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Back to the items').click();
  await btn(page, 'Go to payment').click();
  await expect(btn(page, 'Back to the items')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'already saved' })).toHaveCount(0);
});

test('a rate and quantity typed with spaces round them reach payment as typed without', async ({ page }) => {
  await startBill(page, ' 100 ', ' 2 ');
  await btn(page, 'Go to payment').click();
  await expect(page.locator('.bill-sold strong')).toHaveText('₹210.00');
});

test('goods keep their batch after the place is changed and changed back (D-082)', async ({ page, browser, baseURL }) => {
  // The same batch in two places, by a transfer: its number is then the same in both, which is where the box was once left empty.
  const other = `QB annexe ${u}`;
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const { id: toId } = await api<{ id: string }>(admin.request, 'post', '/stock/locations', { code: `QBA-${u}`, name: other, kind: 'store' });
    const stock = await (await admin.request.get(`/api/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId: plainId, locationId: placeId, limit: 50 }))}`)).json() as
      { batches: { batchId: string }[] };
    await api(admin.request, 'post', '/stock/transfers', { fromId: placeId, toId, businessDate: indiaDate(new Date()), reason: 'E2E: a second place',
      lines: [{ itemId: plainId, qty: '3', batches: [{ batchId: stock.batches[0]!.batchId, qty: '3' }], serials: [] }] });
  } finally {
    await admin.close();
  }
  await startBill(page, '100.00', '1');
  const from = page.getByLabel('Goods leave from');
  await from.selectOption({ label: other });
  await expect(page.getByRole('group', { name: PLAIN }).getByText('On hand here: 3')).toBeVisible();
  await from.selectOption({ label: PLACE });
  await btn(page, 'Go to payment').click();
  await expect(page.getByRole('heading', { name: 'Payment', exact: true, level: 2 })).toBeFocused();
});

test('paying more than the bill is said, and Validate is refused', async ({ page }) => {
  await startBill(page, '100.00', '1');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Add cash').click();
  await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('500.00');
  await expect(page.getByRole('alert').filter({ hasText: 'The payments come to more than the bill of ₹105.00' })).toBeVisible();
  await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  await btn(page, 'Validate').click();
  await expect(page.getByRole('alert').filter({ hasText: /more than the bill/ }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Bill / })).toHaveCount(0);
});

test('a unit sold at another till meanwhile is refused by its name, and another unit then goes through', async ({ page, request, pageProblems }) => {
  const sold = `S${CHASSIS[1]!}`;
  await page.goto('/sales/quick-bill');
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  await search(page).fill(`QS-${u}`);
  await search(page).press('Enter');
  const scooter = page.getByRole('group', { name: SERIAL });
  await scooter.getByLabel('Rate before GST').fill('5000.00');
  await scooter.getByRole('checkbox', { name: new RegExp(CHASSIS[1]!) }).check();
  await expect(fact(page, 'Total')).toHaveText('₹5,250.00');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Add cash').click();
  await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('5250.00');
  // Another till sells that unit first.
  const stock = await (await request.get(`/api/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId: scooterId, locationId: placeId, limit: 50 }))}`)).json() as
    { batches: { batchId: string }[] };
  await api(request, 'post', '/sales/quick-bills', { businessDate: indiaDate(new Date()), locationId: placeId, notes: null,
    payments: [{ method: 'cash', amount: '5250.00' }],
    lines: [{ itemId: scooterId, qty: '1', rate: '5000.00', discountPercent: '0', batches: [{ batchId: stock.batches[0]!.batchId, qty: '1' }], serials: [sold] }] });
  await btn(page, 'Validate').click();
  await expect(page.getByRole('alert').filter({ hasText: `${sold} is no longer in stock here` })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Bill / })).toHaveCount(0);
  expect(pageProblems.splice(0).filter((p) => !p.startsWith('HTTP 422: POST'))).toEqual([]);
  // Back to the items, the line is taken off and the scooter is added again, with the next unit.
  await btn(page, 'Back to the items').click();
  await btn(page, `Remove ${SERIAL}`).click();
  await search(page).fill(`QS-${u}`);
  await search(page).press('Enter');
  await scooter.getByLabel('Rate before GST').fill('5000.00');
  await scooter.getByRole('checkbox', { name: new RegExp(CHASSIS[2]!) }).check();
  await btn(page, 'Go to payment').click();
  await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('5250.00');
  await btn(page, 'Validate').click();
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible();
});

test('the WhatsApp link can be made again after its answer was lost', async ({ page, pageProblems }) => {
  await startBill(page, '100.00', '1');
  await expect(fact(page, 'Total')).toHaveText('₹105.00');
  await btn(page, 'Go to payment').click();
  await btn(page, 'Add cash').click();
  await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('105.00');
  await btn(page, 'Validate').click();
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible();
  const wa = page.getByRole('region', { name: 'Send the invoice by WhatsApp' });
  await wa.getByLabel('Customer’s mobile number').fill('9123456789');
  // The first request reaches the server and its answer is dropped; the cashier's next press is a new request and works.
  let lost = 0;
  await page.route('**/api/sales/invoices/*/links', async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.continue();
    lost += 1;
    await route.fetch();
    return route.abort('aborted');
  });
  await btn(page, 'Make the WhatsApp link').click();
  await expect.poll(() => lost).toBe(1);
  await btn(page, 'Make the WhatsApp link').click();
  const href = (await wa.getByRole('link', { name: /^Open WhatsApp/ }).getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/919123456789\?text=/);
  // The server's "answer not kept" to the resend is the lost answer itself.
  expect(pageProblems.splice(0).filter((p) => !p.startsWith('HTTP 409: POST'))).toEqual([]);
});

test('Discard on a held bill leaves focus on the page heading', async ({ page, request }) => {
  // A bill sold below cost needs an approval, so it is held.
  const stock = await (await request.get(`/api/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId: plainId, locationId: placeId, limit: 50 }))}`)).json() as
    { batches: { batchId: string }[] };
  await api(request, 'post', '/sales/quick-bills/hold', { businessDate: indiaDate(new Date()), locationId: placeId, notes: null, payments: [{ method: 'cash', amount: '11.00' }],
    lines: [{ itemId: plainId, qty: '1', rate: '10.00', discountPercent: '0', batches: [{ batchId: stock.batches[0]!.batchId, qty: '1' }], serials: [] }] });
  await page.goto('/sales/quick-bill');
  await page.getByRole('button', { name: /^Discard/ }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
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
  await expect(btn(page, 'Validate')).toBeEnabled();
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
    await expect(page.getByText('A quick bill needs permission to write sales, deliveries and invoices.')).toBeVisible();
    await expect(btn(page, 'Go to payment')).toHaveCount(0);
    await expectAccessible(page);
  });
});
