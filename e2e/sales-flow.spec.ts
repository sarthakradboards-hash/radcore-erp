// The Sales flow on one form (RAD-222; BRD AC-02): a quotation is sent and confirmed into a sales order, part of it is
// delivered by chassis number, what was delivered is invoiced, the invoice is confirmed, the dealer's outstanding shows
// it, and the payment is registered from the invoice. Every figure to the paisa; the books check ends it (RAD-95).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, showTheme, test } from './fixtures.ts';
import { inMore, more } from './more.ts';
import { noSendOnAnothersInvoice } from './invoice-send-steps.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const DEALER = `Flow dealer ${u}`;
const ITEM = `Flow scooter ${u}`;
const CHASSIS = [1, 2, 3].map((n) => `MA1${u}${n}`);
const PLACE = `Flow showroom ${u}`;
const REJECTS = `Flow rejects ${u}`;
const SECTION = `Showroom <b>stock</b> ${u}`;
const NOTE = `Delivery in two weeks & colour as chosen ${u}`;
let dealerId = '';

async function api<T>(request: APIRequestContext, method: 'post' | 'put' | 'patch', path: string, data: unknown): Promise<T> {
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
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Flow goods ${u}` });
    const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `FS-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: true, hasChassis: true, purchasePrice: '30000' });
    const { id: placeId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `FLOW-${u}`, name: PLACE, kind: 'store' });
    await api(r, 'post', '/stock/locations', { code: `FLOWR-${u}`, name: REJECTS, kind: 'rejected' });
    await receiveStock([{ itemId, qty: '3', rate: '30000', units: CHASSIS.map((chassisNo) => ({ serialNo: `S${chassisNo}`, chassisNo })) }], placeId, today);
    const dealer = await api<{ id: string }>(r, 'post', '/parties', { name: DEALER, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001',
      // A shipping address (RAD-254), in the same state, so the tax is as before.
      shipAddressLine1: `${u} Godown`, shipCity: 'Pune', shipPincode: '411019', shipStateCode: '27' });
    await api(r, 'put', `/parties/${dealer.id}/credit`, { id: dealer.id, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
    dealerId = dealer.id;
    // The dealer's price list, so the price check has a price to check against: drafted, then approved by the owner.
    const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Flow list ${u}`, taxInclusive: false });
    await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '45678.95' }] });
    await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
    try {
      const o = owner.request;
      const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
      const pending = (await (await o.get(`/api/approvals/price-list?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] };
      const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
      const { versionHash } = (await (await o.get(`/api/approvals/price-list/${request}?input=${q({ id: request })}`)).json()) as { versionHash: string };
      await api(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
      await api(o, 'put', `/sales/party-price-lists/${dealer.id}`, { partyId: dealer.id, priceListId: list.id, reason: 'E2E: price list' });
    } finally {
      await owner.close();
    }
  } finally {
    await admin.close();
  }
});

const dialog = (page: Page) => page.getByRole('dialog');
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const bar = (page: Page) => page.getByRole('list', { name: 'Where it is' }).getByRole('listitem');
const linked = (page: Page) => page.getByRole('navigation', { name: 'Related records' });
const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const cells = (page: Page) => page.getByRole('table', { name: /^Lines/ }).getByRole('row').nth(1).getByRole('cell');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
/** The page at 320 px: nothing sideways, and axe clean. */
async function narrow(page: Page) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
}

test.describe.configure({ mode: 'serial' });
/** The posted invoice the journey below leaves, for the credit note after it. */
let invoiced = '';

test('quote, send, confirm, deliver part by chassis, invoice what was delivered, confirm, register the payment', async ({ page, pageProblems, browser, baseURL }) => {
  test.setTimeout(180_000);
  await page.goto('/sales/quotes/new');
  const customer = page.getByRole('combobox', { name: 'Customer' });
  await customer.fill(DEALER);
  await page.getByRole('option', { name: DEALER }).first().click();
  // Clearing the picked name leaves the box empty, and the next letter is the first one (RAD-222).
  await customer.focus();
  await customer.press('ControlOrMeta+a');
  await customer.press('Backspace');
  await expect(customer).toHaveValue('');
  await customer.press('F');
  await expect(customer).toHaveValue('F');
  await customer.fill(DEALER);
  await page.getByRole('option', { name: DEALER }).first().click();

  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line.getByLabel('Quantity').fill('3');
  await line.getByLabel('Rate').fill('45678.95');
  // A section and a note among the lines (RAD-228), by keyboard: the note is moved up past the section; they carry no amount.
  const press = async (name: string) => { await btn(page, name).focus(); await page.keyboard.press('Enter'); };
  await press('Add a section');
  await page.getByRole('textbox', { name: 'Section heading' }).fill(SECTION);
  await press('Add a note');
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill(NOTE);
  await press('Move note 1 up');
  // Focus stays on the button it was pressed on, and after a removal lands on the row that took the place.
  await expect(btn(page, 'Move note 1 up')).toBeFocused();
  await press('Add a note');
  await press('Remove note 2');
  await expect(page.getByRole('group', { name: /^Section 1\b/ })).toBeFocused();
  await expectAccessible(page);
  await narrow(page);
  await btn(page, 'Save the quote').click();
  await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
  await expect(bar(page)).toHaveText(['Quotation (now)', 'Sent', 'Sales Order']);

  await btn(page, 'Mark as sent').click();
  await dialog(page).getByRole('button', { name: 'Mark as sent' }).click();
  await expect(bar(page)).toHaveText(['Quotation (done)', 'Sent (now)', 'Sales Order']);
  await expect(fact(page, 'Total')).toHaveText('₹1,43,889.00');
  await expectAccessible(page);
  await narrow(page);
  // The texts print as text, in their places, and the amounts are the lines' alone; also in the dark theme.
  await expect(page.getByRole('table', { name: /^Lines/ }).getByRole('row').nth(2)).toContainText(NOTE);
  await expect(page.getByRole('table', { name: /^Lines/ }).getByRole('row').nth(3)).toContainText(SECTION);
  await showTheme(page, 'dark');
  await expectAccessible(page);
  await showTheme(page, 'light');

  // By email: no address, and no mail account, are each said in words (a refusal, never a quote that claims to be emailed).
  const byEmail = async () => {
    await btn(page, 'Send by email').click();
    await dialog(page).getByRole('button', { name: 'Send by email' }).click();
  };
  await byEmail();
  await expect(dialog(page)).toContainText('This customer has no email address.');
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await api(page.request, 'patch', `/parties/${dealerId}`, { id: dealerId, email: `flow-${u.toLowerCase()}@example.test` });
  await byEmail();
  // CI has no mail account: the request is refused in words, and the quote never claims to have been emailed.
  await expect(dialog(page)).toContainText('No mail account is set up');
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  const refused = expect.stringMatching(/^HTTP \d{3}: POST .*\/email$/);
  expect(pageProblems.splice(0)).toEqual([refused, refused]);
  await page.reload();
  await expect(page.getByText('Emailed on')).toHaveCount(0);

  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/);
  const orderPath = new URL(page.url()).pathname;
  await expect(bar(page)).toHaveText(['Quotation (done)', 'Sent (done)', 'Sales Order (now)']);
  await expect(fact(page, 'Invoice status')).toHaveText('Nothing to invoice');
  // The order made from the quote took the dealer's shipping address, and its delivery shows the order's (RAD-254).
  const shipTo = `${DEALER}, ${u} Godown, Pune 411019, Maharashtra`;
  await expect(fact(page, 'Ship to')).toHaveText(shipTo);
  await expect(page.getByRole('table', { name: /^Lines/ }).getByRole('row').nth(3)).toContainText(SECTION);

  await page.getByRole('main').getByRole('link', { name: 'Delivery', exact: true }).click();
  await page.getByLabel('Deliver from').selectOption({ label: PLACE });
  const delivering = page.getByRole('group', { name: /^Line 1\b/ });
  for (const chassis of CHASSIS.slice(0, 2)) await delivering.getByRole('checkbox', { name: new RegExp(chassis) }).check();
  await expect(delivering.getByLabel('Quantity to deliver')).toHaveValue('2');
  // A background refresh of the order that fails leaves the half-filled delivery alone.
  const orderRead = (url: URL) => url.pathname === `/api${orderPath}`;
  await page.route(orderRead, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"code":"not_found","message":"gone"}' }));
  const refreshed = page.waitForResponse((r) => orderRead(new URL(r.url())));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await refreshed;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
  await expect(delivering.getByLabel('Quantity to deliver')).toHaveValue('2');
  await page.unroute(orderRead);
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 404: GET .*\/api\/sales\/orders\//)]);
  await btn(page, 'Save the delivery').click();
  await expect(page).toHaveURL(/\/sales\/deliveries\/[0-9a-f-]{36}$/);
  await btn(page, 'Validate').click();
  await dialog(page).getByRole('button', { name: 'Validate' }).click();
  await expect(heading(page)).toHaveText(/^Delivery \S+/);
  await expect(fact(page, 'Ship to')).toHaveText(shipTo);

  await page.goto(orderPath);
  // Item, Quantity, Delivered, Invoiced, To deliver, To invoice.
  await expect(cells(page).nth(2)).toHaveText('2');
  await expect(cells(page).nth(4)).toHaveText('1');
  await expect(cells(page).nth(5)).toHaveText('2');
  await expect(fact(page, 'Invoice status')).toHaveText('To invoice');
  await expect(linked(page).getByRole('link', { name: /^Invoices/ })).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('link', { name: 'Delivery', exact: true })).toBeVisible(); // the rest stays open
  await expectAccessible(page);
  await narrow(page);

  // The section with no billed line under it is said to be left out, quietly, before the draft is made.
  await expect(page.getByText('Left out: 1 section with nothing billed under it')).toBeVisible();
  // A double click makes one draft, not two.
  let drafts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/sales/invoices') drafts += 1; });
  await btn(page, 'Create invoice').dblclick();
  await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/);
  // The order's note came with it (RAD-228), in its place, and the draft's edit form holds it; the section, with no line
  // under it, was left out, so the invoice has no empty heading.
  const invoiceRows = page.getByRole('table', { name: /^Lines/ }).getByRole('row');
  await expect(invoiceRows.nth(2)).toContainText(NOTE);
  await expect(invoiceRows.filter({ hasText: SECTION })).toHaveCount(0);
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(NOTE);
  await expectAccessible(page);
  await narrow(page);
  await page.goBack();
  await btn(page, 'Confirm').click();
  await dialog(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(heading(page)).toHaveText(/^Invoice \S+/);
  expect(drafts).toBe(1);
  await expect(invoiceRows.nth(2)).toContainText(NOTE);
  await expect(invoiceRows.filter({ hasText: SECTION })).toHaveCount(0);
  // Two of three: 2 × 45,678.95 = 91,357.90, plus 2.5% twice, rounded to the rupee.
  await expect(fact(page, 'Taxable value')).toHaveText('₹91,357.90');
  await expect(fact(page, 'CGST')).toHaveText('₹2,283.95');
  await expect(fact(page, 'SGST')).toHaveText('₹2,283.95');
  await expect(fact(page, 'Round-off')).toHaveText('₹0.20');
  await expect(fact(page, 'Total').last()).toHaveText('₹95,926.00');
  // A posted invoice's edit page says it is posted and links to it, not "someone changed this" (RAD-239).
  const posted = page.url();
  await page.goto(`${posted}/edit`);
  await expect(page.getByRole('alert').filter({ hasText: 'This is posted now' })).toBeVisible();
  await page.getByRole('link', { name: 'Open it' }).click();
  await expect(page).toHaveURL(posted);
  // The customer's link shows the note as written, its CSS imported by the component that uses it (RAD-239): a computed style, since CI passed without it once.
  const { path } = await api<{ path: string }>(page.request, 'post', `/sales/invoices/${posted.split('/').pop()}/links`, { id: posted.split('/').pop() });
  const outside = await browser.newContext({ baseURL: baseURL! });
  try {
    const link = await outside.newPage();
    await link.goto(path);
    await expect(link.getByRole('heading', { level: 1 })).toContainText('Tax invoice');
    const note = link.locator('.record-note', { hasText: NOTE });
    await expect(note).toBeVisible();
    expect(await note.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('pre-wrap');
  } finally {
    await outside.close();
  }
  // RAD-245: sent from its own page, by keyboard. The link made above is listed and can't be copied again; one made here is
  // reused until it's cancelled.
  await btn(page, 'Send').focus();
  await page.keyboard.press('Enter');
  const send = page.getByRole('dialog', { name: /^Send invoice / });
  const linkRows = send.getByRole('table', { name: 'Links made for this invoice' }).locator('tbody tr');
  await expect(linkRows).toHaveCount(1);
  // Emailed to the customer's own address (RAD-263): CI has no mail account, so it is refused in words.
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 256 }); // 400% zoom: the refusal is brought into view
  await btn(page, 'Email to the customer').press('Enter');
  await expect(send.getByRole('alert')).toContainText('No mail account is set up yet.');
  await expect(send.getByRole('alert')).toBeInViewport();
  await page.setViewportSize(wide);
  // A wrong number: the box is marked and has the cursor again.
  await send.getByLabel('Customer’s mobile number').fill('12345');
  await btn(page, 'Make the WhatsApp link').click();
  await expect(send.getByLabel('Customer’s mobile number')).toBeFocused();
  await expect(send.getByLabel('Customer’s mobile number')).toHaveAttribute('aria-invalid', 'true');
  await send.getByLabel('Customer’s mobile number').fill('+91 98765 43210');
  await send.getByLabel('Customer’s mobile number').press('Enter');
  const href = (await send.getByRole('link', { name: /^Open WhatsApp/ }).getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
  await btn(page, 'Copy link').click();
  const address = send.getByLabel('Link to the invoice');
  await expect(address).toHaveValue(decodeURIComponent(href).match(/https?:\/\/\S+$/)![0]);
  const first = await address.inputValue();
  await expect(linkRows).toHaveCount(2);
  await expect(linkRows.first()).not.toContainText('Unknown');
  expect(page.url()).toBe(posted);
  await narrow(page);
  // At 320 px the dialog scrolls on its own, so it is measured too.
  await page.setViewportSize({ width: 320, height: 640 });
  // The number's label sits over its box, and the three buttons are one under another, each the same width (RAD-277).
  const label = (await send.locator('label', { hasText: 'Customer’s mobile number' }).boundingBox())!;
  expect((await send.getByLabel('Customer’s mobile number').boundingBox())!.y).toBeGreaterThanOrEqual(label.y + label.height);
  const widths = await Promise.all(['Make the WhatsApp link', 'Email to the customer', 'Copy link'].map(async (n) => Math.round((await btn(page, n).boundingBox())!.width)));
  expect(new Set(widths).size).toBe(1);
  await expect.poll(() => send.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize(wide);
  // Cancelled by someone else while this page is open: Copy link doesn't hand it out again.
  const linksPath = `/api/sales/invoices/${posted.split('/').pop()}/links`;
  const { items: [mine] } = (await (await page.request.get(linksPath)).json()) as { items: { id: string }[] };
  const gone = await page.request.delete(`${linksPath}/${mine!.id}`, { headers: { 'idempotency-key': randomUUID(), origin: new URL(posted).origin } });
  expect(gone.status()).toBe(200);
  await btn(page, 'Copy link').click();
  await expect(address).not.toHaveValue(first);
  await expect(linkRows).toHaveCount(3);
  const second = await address.inputValue();
  await linkRows.first().getByRole('button', { name: /^Cancel link made / }).press('Enter');
  await expect(linkRows.first()).toContainText('Cancelled');
  await expect(btn(page, 'Copy link')).toBeFocused();
  await expect(send.getByRole('link', { name: /^Open WhatsApp/ })).toHaveCount(0);
  await btn(page, 'Copy link').click();
  await expect(address).not.toHaveValue(second);
  await expect(linkRows).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(btn(page, 'Send')).toBeFocused();
  await noSendOnAnothersInvoice(browser, baseURL!, posted);
  // AC-02: the dealer's outstanding shows it.
  await expect(fact(page, 'Amount due')).toHaveText('₹95,926.00');

  const pay = page.getByRole('dialog', { name: 'Register payment' });
  const account = pay.getByLabel('Money account');
  const fill = async () => {
    await btn(page, 'Register payment').click();
    await expect(pay).toContainText('stays on the customer’s account');
    await expect(pay.getByLabel('Amount')).toHaveValue('95926.00');
    const bank = (await account.locator('option', { hasText: /bank/i }).first().textContent())!;
    await account.selectOption({ label: bank });
  };
  // A receipt that saves but isn't applied is not offered again: a second press would record the money twice.
  await fill();
  await pay.getByLabel('Amount').fill('1.00');
  await pay.getByLabel('Payment date').fill('2099-01-01');
  await pay.getByRole('button', { name: 'Register payment' }).click();
  await expect(pay).toContainText('The date can’t be after today.');
  await pay.getByLabel('Payment date').fill(indiaDate(new Date()));
  await page.route('**/api/payments/*/allocations', (route) => route.abort('aborted'));
  await pay.getByRole('button', { name: 'Register payment' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'may not have been applied' })).toBeVisible();
  await expect(btn(page, 'Register payment')).toHaveCount(0);
  await page.unroute('**/api/payments/*/allocations');
  // The two refusals made on purpose above, and nothing else.
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/email$/), expect.stringMatching(/^HTTP 422: POST .*\/api\/payments$/)]);
  await page.reload();
  await fill();
  await expectAccessible(page);
  await pay.getByRole('button', { name: 'Register payment' }).click();
  await expect(pay).toHaveCount(0);
  await expect(page.locator('#main h1')).toBeFocused();
  await expect(fact(page, 'Amount due')).toHaveText('₹0.00');
  await expect(btn(page, 'Register payment')).toHaveCount(0);

  // RAD-246: from the invoice to its delivery and back; Return and Credit note open their forms already filled in.
  await expect(linked(page).getByRole('link', { name: /^Order / })).toBeVisible();
  const deliveryNumber = (await linked(page).getByRole('link', { name: /^Delivery / }).innerText()).replace('Delivery ', '');
  await linked(page).getByRole('link', { name: /^Delivery / }).press('Enter');
  await expect(linked(page).getByRole('link', { name: /^Invoice / })).toBeVisible();
  await more(page).press('Enter');
  await page.getByRole('menuitem', { name: 'Return', exact: true }).press('Enter');
  const back = page.getByRole('group', { name: /^Line 1\b/ });
  await expect(back).toContainText(ITEM);
  await expect(page.getByText(`Against delivery ${deliveryNumber}, ${DEALER}`)).toBeVisible();
  await narrow(page);
  // All of it is invoiced, so the server refuses, and the words say what to do instead.
  // A vehicle line offers no other place, even before its unit is ticked.
  await expect(page.getByLabel('Return to').locator('option', { hasText: PLACE })).toHaveCount(0);
  // A damaged one can go into a rejects place (D-036).
  await expect(page.getByLabel('Return to').locator('option', { hasText: REJECTS })).toHaveCount(1);
  await back.getByRole('checkbox', { name: new RegExp(CHASSIS[0]!) }).check();
  // A returned vehicle goes to a rejects place only.
  await expect(page.getByLabel('Return to').locator('option', { hasText: PLACE })).toHaveCount(0);
  await page.getByLabel('Return to').selectOption({ label: REJECTS });
  await back.getByRole('textbox', { name: /^Into / }).first().fill('1');
  await back.getByLabel(`Condition of S${CHASSIS[0]}`).selectOption({ label: 'Used' });
  await page.getByLabel('Why the goods came back').fill('E2E: refused on purpose');
  await btn(page, 'Save the return').click();
  await expect(page.getByRole('alert').filter({ hasText: 'come back through a credit note' })).toBeVisible();
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/api\/sales\/delivery-returns$/)]);
  await page.goto(posted);
  // The row above the record: the badge and the links keep their own height beside the count tiles.
  await expect(page.locator('.record-linked .kit-badge')).toBeVisible();
  for (const width of [1366, 768, 390]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.locator('.record-linked').evaluate((row) => [...row.querySelectorAll('.kit-badge, a, button')]
      .filter((el) => el.getBoundingClientRect().height > (el.matches('.kit-badge') ? 32 : 52)).map((el) => el.textContent)), `at ${width} px`).toEqual([]);
  }
  await page.setViewportSize(wide);
  // A paid invoice's return leaves the optional refund empty until an account is named, and Cancel goes back (RAD-278).
  await inMore(page, 'Return goods');
  const amount = page.getByLabel('Refund amount');
  await expect(amount).toHaveValue('');
  await page.getByLabel('Pay it from').selectOption({ index: 1 });
  await expect(amount).not.toHaveValue('');
  await page.getByLabel('Pay it from').selectOption({ index: 0 });
  await expect(amount).toHaveValue('');
  await page.getByRole('link', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${posted}$`));
  await inMore(page, 'Credit note');
  await expect(page.getByText(/^Against invoice /)).toBeVisible();
  await expect(page.getByRole('group', { name: /^Line 1\b/ })).toContainText(ITEM);
  await narrow(page);

  await page.goto(orderPath);
  await expect(cells(page).nth(3)).toHaveText('2');
  await expect(cells(page).nth(5)).toHaveText('0');
  await expect(fact(page, 'Invoice status')).toHaveText('Nothing to invoice');
  await linked(page).getByRole('link', { name: 'Invoices 1', exact: true }).click();
  await expect(page).toHaveURL(/\/sales\/invoices\?orderId=/);
  await expect(page.getByRole('row').filter({ hasText: DEALER })).toHaveCount(1);
  await expect(page.getByText('Invoices billing one order’s deliveries.')).toBeVisible();

  // A refused save puts the cursor on the serial picker the server's issue names, one entry of its list included (RAD-242).
  await page.goto('/sales/credit-notes/new');
  await page.getByRole('radio', { name: 'Goods back' }).check();
  await expect(page.getByLabel('Goods come back to').locator('option', { hasText: REJECTS })).toHaveCount(1);
  const billed = posted.split('/').pop()!;
  invoiced = billed;
  const { number } = (await (await page.request.get(`/api/sales/invoices/${billed}?input=${encodeURIComponent(JSON.stringify({ id: billed }))}`)).json()) as { number: string };
  await page.getByRole('combobox', { name: 'Invoice', exact: true }).fill(number);
  await page.getByRole('option', { name: number }).click();
  await btn(page, 'Add its lines').click();
  await page.getByLabel('Reason').fill('E2E: refused on purpose');
  const unit = page.getByRole('checkbox', { name: new RegExp(CHASSIS[0]!) });
  await unit.check();
  await page.getByLabel(`Condition of S${CHASSIS[0]}`).selectOption({ label: 'Used' });
  await page.getByLabel('Goods come back to').selectOption({ label: REJECTS });
  await page.route('**/api/sales/credit-notes', (route) => route.request().method() !== 'POST' ? route.continue() : route.fulfill({
    status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'not_on_source', message: 'Refused', requestId: 'r1',
      issues: [{ path: ['lines', 0, 'serials', 0], code: 'not_on_source', message: 'This unit is not out on this line' }] }) }));
  await btn(page, 'Save the credit note').click();
  await expect(unit).toBeFocused();
  await expect(unit).toHaveAttribute('aria-invalid', 'true');
  await expect(unit).toHaveAccessibleDescription('This unit is not out on this line');
  await page.unroute('**/api/sales/credit-notes');
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/api\/sales\/credit-notes$/)]);

  // The delivery form's picker, on a form that posts at once: the stock engine names the line's `units`.
  const other = `${PLACE} two`;
  await api(page.request, 'post', '/stock/locations', { code: `FLOW2-${u}`, name: other, kind: 'store' });
  await page.goto('/stock/transfers/new');
  for (const [label, place] of [['From', PLACE], ['To', other]] as const) {
    await page.getByRole('combobox', { name: label, exact: true }).fill(place);
    await page.getByRole('option').filter({ has: page.getByText(place, { exact: true }) }).click();
  }
  await page.getByLabel('Reason').fill('E2E: refused on purpose');
  await page.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  const left = page.getByRole('checkbox', { name: new RegExp(CHASSIS[2]!) });
  await left.check();
  await page.route('**/api/stock/transfers', (route) => route.request().method() !== 'POST' ? route.continue() : route.fulfill({
    status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'units_mismatch', message: 'Refused', requestId: 'r2',
      issues: [{ path: ['lines', 0, 'units'], code: 'mismatch', message: 'This unit cannot move' }] }) }));
  await btn(page, 'Transfer it').click();
  await expect(left).toBeFocused();
  await expect(left).toHaveAccessibleDescription('This unit cannot move');
  await page.unroute('**/api/stock/transfers');
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/api\/stock\/transfers$/)]);
});

test.describe('approving a credit note', () => {
  // The person who can't open the note is refused its reads; that is the point.
  test.use({ expectedStatuses: [403] });

  test('someone who may decide but cannot open the note is told, with no Approve; the owner approves it', async ({ page, baseURL }) => {
    await seedRole('appr_credit_blind', 'E2E approves credit notes, no sales', ['session:read', 'credit_notes:approve']);
    // The approvers first: an account made after a request can't decide it.
    const blind = await apiSignIn(baseURL!, (await seedPerson('appr_credit_blind')).email);
    const asker = `E2E Credit Asker ${u}`;
    const admin = await apiSignIn(baseURL!, (await seedPerson('admin', { name: asker })).email);
    try {
      const invoice = (await (await admin.get(`/api/sales/invoices/${invoiced}?input=${encodeURIComponent(JSON.stringify({ id: invoiced }))}`)).json()) as { lines: { id: string }[] };
      const { id } = await api<{ id: string }>(admin, 'post', '/sales/credit-notes', { invoiceId: invoiced, kind: 'value', businessDate: indiaDate(new Date()),
        locationId: null, reason: 'E2E: price agreed lower', refund: null, lines: [{ invoiceLineId: invoice.lines[0]!.id, taxable: '100.00' }] });
      await api(admin, 'post', `/sales/credit-notes/${id}/approval`, { id });

      await changePerson(page, (await blind.storageState()).cookies);
      await page.goto('/approvals');
      await page.getByRole('row').filter({ hasText: asker }).getByRole('button', { name: /^Review: / }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'so it can’t be approved from here' })).toBeVisible();
      await expect(btn(page, 'Reject')).toBeVisible();
      await expect(btn(page, 'Approve and post')).toHaveCount(0);

      await changePerson(page, JSON.parse(readFileSync(stateFor('owner'), 'utf8')).cookies);
      await page.goto('/approvals');
      const row = page.getByRole('row').filter({ hasText: asker });
      await row.getByRole('button', { name: /^Review: / }).click();
      await btn(page, 'Approve and post').click();
      await dialog(page).getByRole('button', { name: 'Approve and post' }).click();
      await expect(row).toHaveCount(0);

      // The posted note is a record page: its number in the crumb, and its invoice and journal entries linked (RAD-278).
      await page.goto(`/sales/credit-notes/${id}`);
      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading).toContainText(/^Credit note /);
      await expect(page.getByRole('navigation', { name: 'You are here' })).toContainText((await heading.innerText()).replace('Credit note ', ''));
      await expect(linked(page).getByRole('link', { name: 'The invoice' })).toHaveAttribute('href', `/sales/invoices/${invoiced}`);
      await expect(page.getByRole('navigation', { name: 'Journal entries' }).getByRole('link', { name: 'Journal entries' })).toBeVisible();
      await page.setViewportSize({ width: 320, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    } finally {
      await blind.dispose();
      await admin.dispose();
    }
  });
});
