// Flow 2, a lead becomes a sale (RAD-130; plan M3-31), through the real screens, each step by the role that would do it:
// sales takes the enquiry, sends a quick reply, schedules and records a test ride, quotes it and confirms the order, then
// books the unit with an advance; stores delivers it; sales fills in the delivery checklist; accounts invoices what was
// delivered, sets the advance off against it and takes the rest. Every figure to the paisa; the books check ends each test (RAD-95).
// The setup (item, places, stock, one unit moved to the demo place, a quick reply) is the admin's, through the API.
import { randomInt, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.describe.configure({ mode: 'serial' });

const u = randomUUID().slice(0, 6).toUpperCase();
const ITEM = `Journey e-bike ${u}`;
const BUYER = `Journey buyer ${u}`;
const STORE = `Journey showroom ${u}`;
const DEMO = `Journey demo bay ${u}`;
const CHASSIS = [1, 2, 3].map((n) => `MA2${u}${n}`);
const SOLD = `S${CHASSIS[0]}`; // the unit the customer books; the third is the demo unit
const DEMO_UNIT = `S${CHASSIS[2]}`;
const FILLER = `filler ride ${u}`;
const REPLY = `Journey reply ${u}`;
const PHONE = `9${String(randomInt(100_000_000, 999_999_999))}`;
const TRACKING = `TRK${u}`.padEnd(60, '7'); // the longest the field takes, with nowhere to break
// 84,999.90 + 5% GST (2,125.00 + 2,125.00) = 89,249.90, rounded to the rupee: 89,250.00 and round-off 0.10.
const RATE = '84999.90';
const TOTAL = '89,250.00';
const ADVANCE = '15000.50';
const LEFT = '74,249.50'; // 89,250.00 - 15,000.50
const today = () => indiaDate(new Date());

const run = { itemId: '', storeId: '', demoId: '', leadPath: '', orderPath: '', bookingPath: '', deliveryPath: '', invoicePath: '', receiptPath: '', unitPath: '' };

async function api<T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await request.get(`/api${path}`)
    : await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const stores = await browser.newContext({ storageState: stateFor('stores'), baseURL: baseURL! });
  try {
    const r = admin.request;
    await openYearFor(today());
    await api(r, 'put', '/gst/rates', { hsn: '8711', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Journey vehicles ${u}` });
    const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `JE-${u}`, name: ITEM, categoryId, hsn: '8711', unit: 'NOS',
      barcode: null, serialised: true, hasChassis: true, purchasePrice: '60000' });
    const { id: storeId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `JST-${u}`, name: STORE, kind: 'store' });
    const { id: demoId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `JDM-${u}`, name: DEMO, kind: 'demo' });
    const batches = await receiveStock([{ itemId, qty: '3', rate: '60000', units: CHASSIS.map((chassisNo) => ({ serialNo: `S${chassisNo}`, chassisNo })) }], storeId, today());
    // The third unit goes to the demo place as a stock transfer, the way stores would, so it becomes a demo unit.
    await api(stores.request, 'post', '/stock/transfers', { fromId: storeId, toId: demoId, businessDate: today(), reason: 'E2E: demo unit',
      lines: [{ itemId, qty: '1', batches: [{ batchId: batches[itemId]!, qty: '1' }], serials: [DEMO_UNIT] }] });
    await api(r, 'post', '/lead-lists/quick-replies', { title: REPLY, body: 'Hello {first_name}, thank you for asking about the e-bike. {owner} will ring you today.' });
    Object.assign(run, { itemId, storeId, demoId });
  } finally {
    await admin.close();
    await stores.close();
  }
});

const dialog = (page: Page) => page.getByRole('dialog');
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const linked = (page: Page) => page.getByRole('navigation', { name: 'Related records' });
const bar = (page: Page) => page.getByRole('list', { name: 'Stage' }).getByRole('listitem');
const courier = (page: Page) => page.getByRole('region', { name: 'Courier', exact: true });

/** Nothing goes off the side of a 320 px phone. */
async function fitsPhone(page: Page) {
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** The owner decides the override waiting on the document at `href`, on the sales approvals screen. */
async function ownerApproves(browser: Browser, baseURL: string, href: string, doc: 'order') {
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    const page = await owner.newPage();
    await page.goto('/sales/approvals');
    const mine = page.getByRole('row').filter({ has: page.locator(`a[href="${href}"]`) });
    await mine.getByRole('button', { name: new RegExp(`^Review the ${doc}`) }).click();
    await btn(page, 'Approve').click();
    await dialog(page).getByRole('button', { name: 'Approve' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(mine).toHaveCount(0);
  } finally {
    await owner.close();
  }
}

test.describe('sales: the enquiry, the ride, the quote and order, the booking', () => {
  test.use({ storageState: stateFor('sales') });

  test('an enquiry, a quick reply and a test ride on the demo unit', async ({ page }) => {
    test.setTimeout(120_000); // twenty rides to seed, and every answer slowed
    // Slow answers, 0 to 600 ms, as a busy server gives them.
    await page.route('**/api/**', async (route) => { await new Promise((r) => setTimeout(r, randomInt(0, 600))); await route.continue(); });
    await page.goto('/crm/leads/new');
    await page.getByRole('textbox', { name: 'Phone' }).fill(PHONE);
    await page.getByRole('textbox', { name: 'Name' }).fill(BUYER);
    await btn(page, 'Add the lead').click();
    await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
    run.leadPath = new URL(page.url()).pathname;
    await expect(heading(page)).toHaveText(BUYER);
    await expect(bar(page).first()).toHaveText('New (now)');

    await btn(page, 'Quick reply').click();
    await dialog(page).getByLabel('Reply').selectOption({ label: REPLY });
    await dialog(page).getByRole('button', { name: 'Show the text' }).click();
    // The text is filled in for this lead: the first name, never the placeholder.
    await expect(dialog(page).getByRole('region', { name: 'The text' })).toContainText(`Hello ${BUYER.split(' ')[0]}, thank you`);
    await dialog(page).getByRole('button', { name: 'Close' }).first().click();

    // A shop that has run for a while has many rides, and the list is oldest first: 20 old ones push the new ride far down the page.
    const leadId = run.leadPath.split('/').pop()!;
    for (let n = 1; n <= 20; n++) {
      await api(page.request, 'post', '/sales/test-rides', { leadId, itemId: run.itemId, serialNo: DEMO_UNIT, note: FILLER,
        scheduledAt: new Date(Date.now() - (30 + n) * 86_400_000).toISOString() });
    }

    await page.goto('/sales/test-rides/new');
    await page.getByLabel('Lead', { exact: true }).selectOption((await page.locator('option', { hasText: BUYER }).getAttribute('value'))!);
    await page.getByRole('combobox', { name: 'Vehicle model' }).fill(ITEM);
    await page.getByRole('option', { name: ITEM }).first().click();
    await page.getByLabel('See the demo units at').selectOption({ label: DEMO });
    await page.getByRole('button', { name: `Use ${DEMO_UNIT}` }).click();
    // A ride that has already happened, in India time, so its outcome can be recorded now.
    const ago = new Date(Date.now() - 10 * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
    await page.getByLabel('When', { exact: true }).fill(ago);
    await btn(page, 'Schedule the ride').click();
    await expect(page).toHaveURL(/\/sales\/test-rides$/);
    const row = page.getByRole('row').filter({ hasText: DEMO_UNIT }).filter({ hasNotText: FILLER });
    // 50 to a page, oldest first: with many rides the new one is on a later page.
    const more = page.getByRole('button', { name: 'Show more' });
    await expect(async () => {
      if ((await row.count()) === 0 && (await more.count()) > 0) await more.click();
      await expect(row).toHaveCount(1, { timeout: 2000 });
    }).toPass();
    await expect(row).toContainText(BUYER);
    await row.getByRole('button', { name: `Record how it went: ride on ${DEMO_UNIT}` }).click();
    await dialog(page).getByLabel('Outcome').selectOption({ label: 'Liked it' });
    await dialog(page).getByRole('button', { name: 'Record it' }).click();
    await expect(row).toContainText('Liked it');
    // The page was scrolled to the new ride, so its sticky header lies over the toolbar: look at the page from the top, as a person coming back to it would.
    await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('#main')?.scrollTo(0, 0); });
    await expectAccessible(page);
  });
});

test.describe('sales, then stores, then sales again', () => {
  test.use({ storageState: stateFor('sales') });

  test('the lead is quoted and the quote sent; confirming the order asks for an override', async ({ page, pageProblems }) => {
    await page.goto(run.leadPath);
    await page.getByRole('link', { name: 'New quotation', exact: true }).click();
    const line = page.getByRole('group', { name: /^Line 1\b/ });
    await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
    await page.getByRole('option', { name: ITEM }).first().click();
    await line.getByLabel('Rate').fill(RATE);
    // The sale is over the B2C limit, so the new customer is asked for an address now, and the invoice later has it (RAD-235).
    await expect(page.getByRole('status').filter({ hasText: /^Needed/ })).toBeVisible();
    await page.getByLabel('Address (needed)').fill('12 Test Road, Bhosari');
    await page.getByLabel('City (needed)').fill('Pune');
    await page.getByLabel('PIN code (needed)').fill('411026');
    await btn(page, 'Save the quote').click();
    await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('definition').filter({ hasText: BUYER })).toBeVisible();
    await btn(page, 'Mark as sent').click();
    await dialog(page).getByRole('button', { name: 'Mark as sent' }).click();
    await expect(fact(page, 'Total')).toHaveText(`₹${TOTAL}`);
    // A first sale to a new customer has no credit and no price list to check against, so the order stops for an override.
    await btn(page, 'Confirm').click();
    await dialog(page).getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog(page).getByRole('alert').first()).toContainText('needs someone else to approve an override');
    await dialog(page).getByRole('button', { name: 'Ask for an override' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/);
    run.orderPath = new URL(page.url()).pathname;
    expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/confirm$/)]);
  });

  test('the owner approves the override and the order confirms', async ({ page, browser, baseURL }) => {
    await ownerApproves(browser, baseURL!, run.orderPath, 'order');
    await page.goto(run.orderPath);
    await btn(page, 'Confirm').click();
    await dialog(page).getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByRole('list', { name: 'Where it is' }).getByRole('listitem').last()).toHaveText('Sales Order (now)');
    await expectAccessible(page);
  });

  test('the booking holds the unit and takes the advance', async ({ page }) => {
    await page.goto('/sales/bookings/new');
    await page.getByRole('combobox', { name: 'Order', exact: true }).fill(BUYER);
    // Inside the picker's list: the Enquiry drop-down below has an option naming the buyer too.
    await page.getByRole('listbox', { name: 'Suggestions' }).getByRole('option', { name: BUYER }).click();
    await page.getByLabel('Order line', { exact: true }).selectOption({ index: 1 });
    // The order's quotation came from the enquiry, so the booking starts from it (RAD-235).
    await expect(page.getByLabel('Enquiry (optional)').locator('option:checked')).toContainText(BUYER);
    await page.getByLabel('See the units at').selectOption({ label: STORE });
    await page.getByRole('button', { name: `Use ${SOLD}` }).click();
    await page.getByLabel('Amount', { exact: true }).fill(ADVANCE);
    const account = page.getByLabel('Paid into');
    await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! });
    await btn(page, 'Save the booking').click();
    await expect(page).toHaveURL(/\/sales\/bookings\/[0-9a-f-]{36}$/);
    run.bookingPath = new URL(page.url()).pathname;
    await expect(heading(page)).toHaveText(/^Booking \S+/);
    await expect(page.getByText('Held for this customer until it is delivered')).toBeVisible();
    await expect(fact(page, 'Advance taken')).toHaveText('₹15,000.50');
    await expect(fact(page, 'Advance left')).toHaveText('₹15,000.50');
    await expect(fact(page, 'Unit')).toContainText(SOLD);
    await expectAccessible(page);
  });
});

test.describe('stores', () => {
  test.use({ storageState: stateFor('stores') });

  test('delivers the booked unit by its chassis number, on the order\'s approval', async ({ page }) => {
    await page.goto(run.orderPath);
    await linked(page).getByRole('link', { name: 'Delivery', exact: true }).click();
    await page.getByLabel('Deliver from').selectOption({ label: STORE });
    const delivering = page.getByRole('group', { name: /^Line 1\b/ });
    await delivering.getByRole('checkbox', { name: new RegExp(CHASSIS[0]!) }).check();
    await expect(delivering.getByLabel('Quantity to deliver')).toHaveValue('1');
    await btn(page, 'Save the delivery').click();
    await expect(page).toHaveURL(/\/sales\/deliveries\/[0-9a-f-]{36}$/);
    run.deliveryPath = new URL(page.url()).pathname;
    // The customer has no credit, so the goods leaving before the invoice is paid are over the limit; the owner's approval
    // of the order (RAD-234) already covers that, so the delivery posts without another one.
    await btn(page, 'Validate').click();
    await dialog(page).getByRole('button', { name: 'Validate' }).click();
    await expect(heading(page)).toHaveText(/^Delivery \S+/);
    await expectAccessible(page);
  });

  test('adds the courier to the posted delivery, corrects it, and has the WhatsApp message ready', async ({ page }) => {
    await page.goto(run.deliveryPath);
    const number = (await heading(page).innerText()).replace('Delivery ', '').trim();
    await btn(page, 'Add courier details').click();
    await dialog(page).getByLabel('Courier', { exact: true }).fill('Blue Dart');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await expect(courier(page)).toContainText('Blue Dart');
    await expect(page.getByLabel('Customer’s mobile number')).toHaveCount(0); // no tracking number to send yet

    await btn(page, 'Change courier details').click();
    await dialog(page).getByLabel('Courier', { exact: true }).fill('DTDC');
    await dialog(page).getByLabel(/^Tracking number/).fill(TRACKING);
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await expect(courier(page)).toContainText(`DTDC, tracking number ${TRACKING}`);
    await fitsPhone(page);

    await page.getByLabel('Customer’s mobile number').fill(PHONE);
    await btn(page, 'Make the WhatsApp link').click();
    const message = `Your delivery ${number} is with DTDC. Tracking number: ${TRACKING}.`;
    await expect(page.getByRole('link', { name: 'Open WhatsApp (new tab)' }))
      .toHaveAttribute('href', `https://wa.me/91${PHONE}?text=${encodeURIComponent(message)}`);
    await expectAccessible(page);

    await page.goto(run.orderPath);
    await expect(fact(page, 'Courier')).toContainText(`${number}: DTDC, tracking number ${TRACKING}`);
    await fitsPhone(page);
  });
});

test.describe('sales, the checklist', () => {
  test.use({ storageState: stateFor('sales') });

  test('sees the courier on the delivery, with no way to add or change it', async ({ page }) => {
    await page.goto(run.deliveryPath);
    await expect(courier(page)).toContainText(TRACKING);
    await expect(page.getByRole('button', { name: /courier details/ })).toHaveCount(0);
  });

  test('the booking is delivered and its checklist is filled in with a photo and a signed note', async ({ page, pageProblems }) => {
    await page.goto(run.bookingPath);
    await expect(page.getByText('Held for this customer')).toHaveCount(0);
    const checklist = page.getByRole('region', { name: 'Delivery checklist' });
    await expect(checklist).toContainText('Not complete yet');
    await checklist.getByRole('checkbox', { name: 'The unit was inspected with the customer' }).check();
    await checklist.getByRole('checkbox', { name: 'The rider was briefed' }).check();
    await checklist.getByRole('checkbox', { name: 'The warranty is registered' }).check();
    // A one-pixel PNG for the photo, and a one-page PDF for the signed note: both must pass the file check.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    await checklist.getByLabel('Delivery photo').setInputFiles({ name: `photo-${u}.png`, mimeType: 'image/png', buffer: png });
    await checklist.getByLabel('Signed delivery note').setInputFiles({ name: `note-${u}.pdf`, mimeType: 'application/pdf', buffer: pdf });
    await expect(checklist.getByText('New file ready to save.')).toHaveCount(2);
    await btn(page, 'Save the checklist').click();
    await expect(checklist).toContainText('Complete', { timeout: 60_000 });
    await expect(checklist).not.toContainText('Not complete yet');
    await expect(checklist.getByText('Attached.')).toHaveCount(2);
    // While the worker checks the two files the save answers 422 not_ready and the screen tries again: as many tries as it takes, nothing else.
    expect(pageProblems.splice(0).filter((p) => !/^HTTP 422: PUT .*\/sales\/bookings\/[0-9a-f-]{36}\/checklist$/.test(p))).toEqual([]);
    await expectAccessible(page);
  });
});

test.describe('accounts', () => {
  test.use({ storageState: stateFor('accounts') });

  test('invoices what was delivered, sets the advance off against it and takes the rest', async ({ page }) => {
    // The customer the quote made already has its address, asked for on the quote (RAD-235): nothing to add by hand before invoicing.
    await page.goto(run.orderPath);
    await btn(page, 'Create invoice').click();
    await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/);
    run.invoicePath = new URL(page.url()).pathname;
    // The same credit stop a third time, and the same approval of the order covers it: one decision for the whole sale.
    await btn(page, 'Confirm').click();
    await dialog(page).getByRole('button', { name: 'Confirm' }).click();
    await expect(heading(page)).toHaveText(/^Invoice \S+/);
    await expect(fact(page, 'Taxable value')).toHaveText(`₹${RATE.replace(/^84999/, '84,999')}`);
    await expect(fact(page, 'CGST')).toHaveText('₹2,125.00');
    await expect(fact(page, 'SGST')).toHaveText('₹2,125.00');
    await expect(fact(page, 'Round-off')).toHaveText('₹0.10');
    await expect(fact(page, 'Total').last()).toHaveText(`₹${TOTAL}`);
    await expect(fact(page, 'Amount due')).toHaveText(`₹${TOTAL}`);

    // The booking's advance is a receipt still to be applied: the payment dialog says so and points to it.
    await btn(page, 'Register payment').click();
    const pay = page.getByRole('dialog', { name: 'Register payment' });
    await expect(pay).toContainText('This customer has money not yet applied');
    await expect(pay).toContainText('₹15,000.50 left');
    await pay.getByRole('link', { name: 'Open the receipt' }).click();
    await expect(page).toHaveURL(/\/accounts\/payments\/[0-9a-f-]{36}$/);
    run.receiptPath = new URL(page.url()).pathname;
    await expect(fact(page, 'Amount')).toHaveText('₹15,000.50');
    await expect(fact(page, 'Applied to bills')).toHaveText('₹0.00');
    await btn(page, 'Apply to bills').click();
    const apply = dialog(page);
    await apply.getByLabel(/^Apply to /).fill(ADVANCE);
    await apply.getByRole('button', { name: 'Apply it' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(fact(page, 'Applied to bills')).toHaveText('₹15,000.50');
    await expect(fact(page, 'Left')).toHaveText('₹0.00');
    await expect(btn(page, 'Apply to bills')).toHaveCount(0); // nothing of the receipt is left

    await page.goto(run.invoicePath);
    await expect(fact(page, 'Amount due')).toHaveText(`₹${LEFT}`);
    await btn(page, 'Register payment').click();
    await expect(pay).not.toContainText('money not yet applied');
    await expect(pay.getByLabel('Amount')).toHaveValue('74249.50');
    const account = pay.getByLabel('Money account');
    await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! });
    await pay.getByRole('button', { name: 'Register payment' }).click();
    await expect(pay).toHaveCount(0);
    await expect(fact(page, 'Amount due')).toHaveText('₹0.00');
    await expect(btn(page, 'Register payment')).toHaveCount(0);
    await expectAccessible(page);
  });
});

test.describe('the sale as it stands', () => {
  test.use({ storageState: stateFor('sales') });

  test('the lead is won and links to the sale; the booking’s advance is used up', async ({ page }) => {
    await page.goto(run.leadPath);
    await expect(bar(page).last()).toHaveText('Converted (now)');
    const docs = page.getByRole('navigation', { name: 'Quotations and orders' });
    await expect(docs.getByRole('link', { name: /^Quotation / })).toHaveCount(1);
    await docs.getByRole('link', { name: /^Sales Order / }).click();
    await expect(page).toHaveURL(run.orderPath);
    await expect(page.getByRole('definition').filter({ hasText: BUYER })).toBeVisible();

    await page.goto(run.bookingPath);
    await expect(fact(page, 'Advance taken')).toHaveText('₹15,000.50');
    await expect(fact(page, 'Advance left')).toHaveText('₹0.00');
  });
});

test.describe('admin, the figures behind it', () => {
  test.use({ storageState: stateFor('admin') });

  test('search finds the sold unit by its chassis number; its page shows the sale, the warranty and its job', async ({ page }) => {
    const r = page.request;
    const { id: typeId } = await api<{ id: string }>(r, 'post', '/service/product-types', { name: `Journey type ${u}` });
    await api(r, 'put', `/service/models/${run.itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
    const parties = await api<{ items: { id: string; name: string }[] }>(r, 'post', '/parties/find', { filter: { search: BUYER }, limit: 50 });
    const job = await api<{ number: string }>(r, 'post', '/jobs', { partyId: parties.items.find((p) => p.name === BUYER)!.id, customer: null,
      itemId: run.itemId, modelText: null, productTypeId: null, serialNo: SOLD, colour: null, issue: `Journey fault ${u}`, note: null, itemsLeft: [],
      warranty: 'warranty', warrantyReason: null, photoIds: [], customerSignatureId: await seedReadyFile('job_signature'),
      receiverSignatureId: await seedReadyFile('job_signature') });

    await page.goto('/');
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    const found = page.getByRole('dialog', { name: 'Search' });
    await found.getByRole('searchbox').fill(CHASSIS[0]!);
    await found.locator('a[href^="/stock/units/"]').click();
    await expect(heading(page)).toHaveText(`Unit ${SOLD}`);
    await expect(fact(page, 'Owner')).toHaveText(BUYER);
    await expect(fact(page, 'Sale date')).toHaveText(formatDate(today()));
    await expect(fact(page, 'Warranty')).toContainText('Under warranty until');
    await expectAccessible(page);
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 720 });

    const unit = page.url();
    writeFileSync('e2e/unit-shot.json', JSON.stringify({ path: new URL(unit).pathname, unsold: CHASSIS[1] }));
    run.unitPath = new URL(unit).pathname;
    await fact(page, 'Invoice').getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`${run.invoicePath}$`));
    await page.goto(unit);
    await page.getByRole('table', { name: 'Service jobs' }).getByRole('link', { name: job.number }).click();
    await expect(page).toHaveURL(/\/workshop\/jobs\/[0-9a-f-]{36}$/);
  });

  test('a person without sales access sees no buyer and no way into the sale', async ({ browser, baseURL }) => {
    await seedRole('unit_stock_only', 'E2E sees stock only', ['session:read', 'stock:read']);
    const signedIn = await apiSignIn(baseURL!, (await seedPerson('unit_stock_only')).email);
    const context = await browser.newContext({ storageState: await signedIn.storageState(), baseURL: baseURL! });
    try {
      const page = await context.newPage();
      await page.goto(run.unitPath);
      await expect(fact(page, 'Owner')).toHaveText('You don’t have the right to see who bought it');
      const delivered = page.getByRole('table', { name: /^Trail/ }).getByRole('row', { name: /Delivered/ });
      await expect(delivered).toBeVisible();
      await expect(delivered.getByRole('link')).toHaveCount(0);
      await expect(page.getByText(BUYER)).toHaveCount(0);
      const refused = await context.request.get(`/api${run.deliveryPath}`);
      expect(refused.status()).toBe(403);
      expect(await refused.text()).not.toContain(BUYER);
    } finally {
      await context.close();
      await signedIn.dispose();
    }
  });

  test('one customer, one unit moved once, the stock and the serial', async ({ request }) => {
    const parties = await api<{ items: { id: string; name: string }[] }>(request, 'post', '/parties/find', { filter: { search: BUYER }, limit: 50 });
    expect(parties.items.filter((p) => p.name === BUYER), 'the customer was made once, by the quote').toHaveLength(1);
    const at = (locationId: string) => api<{ position: string; units?: { items: { serialNo: string; condition: string }[] } }>(
      request, 'get', `/stock/on-hand?input=${q({ itemId: run.itemId, locationId, limit: 200 })}`);
    const store = await at(run.storeId);
    expect(store.position, 'three received, one moved to demo, one delivered').toBe('1.000');
    expect(store.units?.items.map((x) => x.serialNo), 'the delivered unit has left the showroom, and only it').toEqual([`S${CHASSIS[1]}`]);
    const demo = await at(run.demoId);
    expect(demo.position).toBe('1.000');
    expect(demo.units?.items.map((x) => `${x.serialNo}:${x.condition}`)).toEqual([`${DEMO_UNIT}:demo`]);
  });
});
