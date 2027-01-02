// Register payment (RAD-223; BRD AC-03): one receipt recorded from an invoice is applied to it and to the dealer's other open
// invoice, to the paisa. The dialog and the page warn of a receipt waiting for approval and of money not yet applied.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const today = indiaDate(new Date());
// A made-up GSTIN: only a registered supplier's bill carries GST (RAD-267).
const first14 = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}A1Z`;
const GSTIN = `${first14}${gstinCheckChar(first14)}`;
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
let dealerId = '';
let itemId = '';
let locationId = '';
let batchId = '';
// The setup's calls are this file's own person's: the shared admin's requests a minute are spent by every file (RC-194).
let setup: APIRequestContext;

async function api<T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await request.get(`/api${path}`) : await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

/** An invoice to the dealer for `qty` of the part, at 1,000.00 + 5% each: posted, or left a draft (no number). */
async function invoiceFor(r: APIRequestContext, qty: string, post = true): Promise<{ id: string; number: string }> {
  const order = await api<{ id: string }>(r, 'post', '/sales/orders', { partyId: dealerId, businessDate: today, notes: null,
    lines: [{ itemId, qty, rate: '1000.00', discountPercent: '0' }] });
  await api(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
  const { lines } = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
  const delivery = await api<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId, businessDate: today, notes: null,
    lines: [{ orderLineId: lines[0]!.id, qty, batches: [{ batchId, qty }], serials: [] }] });
  await api(r, 'post', `/sales/deliveries/${delivery.id}/post`, { id: delivery.id });
  const delivered = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${delivery.id}?input=${enc({ id: delivery.id })}`);
  const draft = await api<{ id: string }>(r, 'post', '/sales/invoices', { partyId: dealerId, businessDate: today, notes: null, shipTo: null,
    lines: [{ deliveryLineId: delivered.lines[0]!.id, qty }] });
  if (!post) return { id: draft.id, number: '' };
  const { number } = await api<{ number: string }>(r, 'post', `/sales/invoices/${draft.id}/post`, { id: draft.id });
  return { id: draft.id, number };
}

test.beforeAll(async ({ browser, baseURL }) => {
  setup = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Pay setup ${u}` })).email);
  const r = setup;
  await openYearFor(today);
  await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Pay goods ${u}` });
  ({ id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `PY-${u}`, name: `Pay part ${u}`, categoryId, hsn: '9503', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' }));
  ({ id: locationId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `PAY-${u}`, name: `Pay store ${u}`, kind: 'store' }));
  batchId = (await receiveStock([{ itemId, qty: '100', rate: '500' }], locationId, today))[itemId]!;
  dealerId = (await api<{ id: string }>(r, 'post', '/parties', { name: `Pay dealer ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  await api(r, 'put', `/parties/${dealerId}/credit`, { id: dealerId, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
  const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Pay list ${u}`, taxInclusive: false });
  await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '1000.00' }] });
  await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const o = owner.request;
    const pending = await api<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`);
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = await api<{ versionHash: string }>(o, 'get', `/approvals/price-list/${request}?input=${enc({ id: request })}`);
    await api(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
    await api(o, 'put', `/sales/party-price-lists/${dealerId}`, { partyId: dealerId, priceListId: list.id, reason: 'E2E: price list' });
  } finally {
    await owner.close();
  }
});
test.afterAll(async () => { await setup?.dispose(); });

const pay = (page: Page) => page.getByRole('dialog', { name: 'Register payment' });
const open = (page: Page) => page.getByRole('button', { name: 'Register payment', exact: true });
const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const main = (page: Page) => page.locator('#main');
const account = async (page: Page, name: RegExp) => {
  const select = pay(page).getByLabel('Money account');
  await select.selectOption({ label: (await select.locator('option', { hasText: name }).first().textContent())! });
};

test('a draft shows its figures marked as a draft’s, and the list keeps them off', async ({ page }) => {
  const draft = await invoiceFor(setup, '1', false);
  await page.goto(`/sales/invoices/${draft.id}`);
  await expect(fact(page, 'Draft total').first()).toHaveText('₹1,050.00');
  await expect(main(page).getByText('These are a draft’s figures')).toBeVisible();
  await page.goto('/sales/invoices');
  const row = main(page).getByRole('row').filter({ has: page.locator(`a[href="/sales/invoices/${draft.id}"]`) });
  await expect(row).toContainText('No total until it’s posted');
  await expect(row).not.toContainText('1,050.00');
  await api(setup, 'post', `/sales/invoices/${draft.id}/post`, { id: draft.id });
  await page.goto(`/sales/invoices/${draft.id}`);
  await expect(main(page).getByText('Not paid', { exact: true })).toBeVisible();
  await expect(main(page).getByText('Draft total')).toHaveCount(0);
});

// Each test makes its own invoices: a retry seeds everything again, so nothing may lean on an earlier test's money.
test('one receipt against two invoices, with warnings for money that has not reached a bill', async ({ page }) => {
  test.setTimeout(120_000);
  // 1,000.00 + 5% = 1,050.00 and 2,000.00 + 5% = 2,100.00.
  const [first, second] = [await invoiceFor(setup, '1'), await invoiceFor(setup, '2')];
  await page.goto(`/sales/invoices/${first.id}`);
  await expect(main(page).getByText('Not paid', { exact: true })).toBeVisible();
  await open(page).click();
  await expect(pay(page).getByLabel('Amount', { exact: true })).toHaveValue('1050.00');
  // More on the other invoice than the amount is refused before anything is saved.
  const other = pay(page).getByLabel(new RegExp(`^Pay ${second.number}`));
  await other.fill('2000.00');
  await account(page, /bank/i);
  await pay(page).getByRole('button', { name: 'Register payment' }).click();
  await expect(pay(page)).toContainText('The other bills add up to more than this amount');
  await pay(page).getByLabel('Amount', { exact: true }).fill('3000.50');
  await expect(pay(page)).toContainText('This invoice gets ₹1,000.50.');
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
  await pay(page).getByRole('button', { name: 'Register payment' }).click();
  await expect(pay(page)).toHaveCount(0);
  await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused();
  await expect(fact(page, 'Amount due')).toHaveText('₹49.50');
  await expect(main(page).getByText('Partially paid', { exact: true })).toBeVisible();
  // The receipt that paid it is named, and linked (RAD-277).
  await expect(page.getByRole('link', { name: /^Receipt / })).toBeVisible();
  // The entry it posted, behind the button (a receipt's is the receipt's, not the invoice's).
  await page.getByRole('link', { name: 'Journal entries' }).click();
  await expect(main(page).getByRole('table', { name: 'Journal' }).getByRole('row').filter({ hasText: 'Invoice' })).toHaveCount(1);
  await expectAccessible(page);
  // The list carries the status and filters on it.
  await page.goto('/sales/invoices');
  const row = (n: string) => main(page).getByRole('row').filter({ hasText: n });
  await expect(row(first.number)).toContainText('Partially paid');
  await main(page).getByRole('combobox', { name: 'Payment', exact: true }).selectOption({ label: 'Not paid' });
  await expect(row(first.number)).toHaveCount(0);
  await main(page).getByRole('combobox', { name: 'Payment', exact: true }).selectOption({ label: 'Partially paid' });
  await expect(row(second.number)).toContainText('Partially paid');
  await expectAccessible(page);
  await page.goto(`/sales/invoices/${second.id}`);
  await expect(fact(page, 'Amount due')).toHaveText('₹100.00');

  // A receipt over the day's cash limit waits for approval, and one recorded but never applied stays on account: both are named.
  const accounts = await api<{ items: { id: string; cash: boolean }[] }>(page.request, 'get', `/money-accounts?input=${enc({})}`);
  const receipt = (cash: boolean, amount: string) => api(page.request, 'post', '/payments', { kind: 'receipt', partyId: dealerId, businessDate: today, amount,
    accountId: accounts.items.find((a) => a.cash === cash)!.id });
  await receipt(true, '200000.00');
  await receipt(false, '25.00');
  await page.reload();
  const waiting = 'A receipt of ₹2,00,000.00 from this customer is waiting for approval.';
  await expect(main(page).getByText(waiting)).toBeVisible();
  await expect(main(page).getByText(/money not yet applied: receipt .*₹25\.00 left/)).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'Open the receipt' })).toHaveCount(2);
  await open(page).click();
  await expect(pay(page).getByText(waiting)).toBeVisible();
  await expectAccessible(page);
});

test('a customer’s statement offers a box for each open bill, as a receipt', async ({ page }) => {
  const invoice = await invoiceFor(setup, '1');
  await page.goto(`/accounts/collect/${dealerId}`);
  await open(page).click();
  await expect(pay(page).getByLabel(new RegExp(`^Pay ${invoice.number}`))).toBeVisible();
  await expect(pay(page)).toContainText(/Receipt: ₹/);
});

// auditor-3 on #719: a refresh that fails after a payment keeps the old amount due, so paying must not be offered on it.
test('after a payment whose refresh failed, offers nothing until a read works; unreadable warnings are said', async ({ page, browser, baseURL, pageProblems }) => {
  test.setTimeout(120_000);
  const second = await invoiceFor(setup, '2');
  await elsewhere(browser, baseURL!, { partyId: dealerId, kind: 'receipt', table: 'invoices', id: second.id }, '2000.00');
  await page.goto(`/sales/invoices/${second.id}`);
  await open(page).click();
  // A refresh that fails under an open dialog keeps it; closing it then must not leave focus on the body.
  const gone = new RegExp(`/api/sales/invoices/${second.id}($|\\?)`);
  await page.route(gone, (route) => route.abort());
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  const notice = main(page).getByText('These figures couldn’t be refreshed and may be out of date.');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(pay(page)).toHaveCount(0);
  await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused();
  await page.unroute(gone);
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  await open(page).click();
  await pay(page).getByLabel('Amount', { exact: true }).fill('10.00');
  await account(page, /bank/i);
  const read = new RegExp(`/api/sales/invoices/${second.id}($|\\?)`);
  await page.route(read, (route) => route.abort());
  await pay(page).getByRole('button', { name: 'Register payment' }).click();
  const stale = main(page).getByText('These figures couldn’t be refreshed and may be out of date.');
  await expect(stale).toBeVisible({ timeout: 30_000 });
  await expect(open(page)).toHaveCount(0);
  await page.unroute(read);
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect(stale).toHaveCount(0);
  await expect(fact(page, 'Amount due')).toHaveText('₹90.00');
  await expect(open(page)).toBeVisible();
  await page.route('**/api/payments?*', (route) => route.abort());
  await page.reload();
  await expect(main(page).getByText(/couldn’t be checked/)).toBeVisible({ timeout: 30_000 });
  // The reads stopped on purpose above.
  pageProblems.splice(0);
});

// e2e-3 on #719: a refused receipt stays a draft, and Payments must not call it waiting.
test('a refused receipt reads Not approved in Payments, in the list and on its page', async ({ page, browser, baseURL }) => {
  const accounts = await api<{ items: { id: string; cash: boolean }[] }>(page.request, 'get', `/money-accounts?input=${enc({})}`);
  const held = await api<{ id: string }>(page.request, 'post', '/payments', { kind: 'receipt', partyId: dealerId, businessDate: today, amount: '210000.00',
    accountId: accounts.items.find((a) => a.cash)!.id });
  await page.goto(`/accounts/payments/${held.id}`);
  await expect(main(page).getByRole('heading', { level: 1, name: 'Receipt waiting for approval' })).toBeVisible();
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const pending = await api<{ items: { id: string; recordId: string }[] }>(owner.request, 'get', `/approvals/cash-limit?input=${enc({ filter: {}, limit: 100 })}`);
    const request = pending.items.find((i) => i.recordId === held.id)!.id;
    await api(owner.request, 'post', `/approvals/cash-limit/${request}/decision`, { id: request, decision: 'reject', reason: 'E2E: take it by bank' });
  } finally {
    await owner.close();
  }
  await page.reload();
  await expect(main(page).getByRole('heading', { level: 1, name: 'Receipt not approved' })).toBeVisible();
  await page.goto('/accounts/payments');
  await expect(main(page).getByRole('row').filter({ hasText: '2,10,000.00' })).toContainText('Not approved');
});

// A phone's card leaves some columns out; a cancelled invoice must still say so.
test('a cancelled invoice says so on its phone card', async ({ page, browser, baseURL }) => {
  const gone = await invoiceFor(setup, '1');
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    await api(owner.request, 'post', `/sales/invoices/${gone.id}/cancel`, { id: gone.id, businessDate: today, reason: 'E2E: raised by mistake' });
  } finally {
    await owner.close();
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/sales/invoices');
  await expect(main(page).getByRole('row').filter({ hasText: gone.number }).getByText('Cancelled', { exact: true })).toBeVisible();
});

// RAD-265: someone else takes or makes a payment after this page read the balance. Pressing Register payment reads it anew.
type Doc = { partyId: string; kind: 'receipt' | 'payment'; table: 'invoices' | 'purchase_bills'; id: string };

/** Another person records money against the document and applies it, as their own screen would. */
async function elsewhere(browser: Browser, baseURL: string, doc: Doc, amount: string): Promise<void> {
  const other = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    const accounts = await api<{ items: { id: string; cash: boolean }[] }>(other.request, 'get', `/money-accounts?input=${enc({})}`);
    const { id } = await api<{ id: string }>(other.request, 'post', '/payments', { kind: doc.kind, partyId: doc.partyId, businessDate: today, amount,
      accountId: accounts.items.find((a) => !a.cash)!.id });
    await api(other.request, 'post', `/payments/${id}/allocations`, { id, businessDate: today, lines: [{ documentTable: doc.table, documentId: doc.id, amount }] });
  } finally {
    await other.close();
  }
}
const recorded = async (doc: Doc) => (await api<{ items: unknown[] }>(setup, 'get',
  `/payments?input=${enc({ filter: { partyId: doc.partyId, kind: doc.kind }, limit: 100 })}`)).items.length;
const submit = (page: Page) => pay(page).getByRole('button', { name: 'Register payment' }).click();
const amountBox = (page: Page) => pay(page).getByLabel('Amount', { exact: true });

// RAD-274 (auditor-web on #871): a customer's open bills are read from their statement, which the save doesn't read anew.
test('applying a receipt again offers what is open now, not the list read the first time', async ({ page }) => {
  test.setTimeout(120_000);
  const invoice = await invoiceFor(setup, '1');
  const accounts = await api<{ items: { id: string; cash: boolean }[] }>(setup, 'get', `/money-accounts?input=${enc({})}`);
  const receipt = await api<{ id: string }>(setup, 'post', '/payments', { kind: 'receipt', partyId: dealerId, businessDate: today, amount: '300.00',
    accountId: accounts.items.find((a) => !a.cash)!.id });
  await page.goto(`/accounts/payments/${receipt.id}`);
  const apply = page.getByRole('button', { name: 'Apply to bills' });
  const form = page.getByRole('dialog');
  const box = (left: string) => form.getByLabel(new RegExp(`^Apply to ${invoice.number} .*${left}`));
  await apply.click();
  await box('1,050\\.00').fill('100.00');
  await form.getByRole('button', { name: 'Apply it' }).click();
  await expect(form).toHaveCount(0);
  await apply.click();
  await expect(box('950\\.00')).toBeVisible();
});

test('on an invoice paid in full while the form is open, the form stays and says nothing is owed', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const doc: Doc = { partyId: dealerId, kind: 'receipt', table: 'invoices', id: (await invoiceFor(setup, '1')).id };
  await page.goto(`/sales/invoices/${doc.id}`);
  await open(page).click();
  await account(page, /bank/i);
  await elsewhere(browser, baseURL!, doc, '1050.00');
  const before = await recorded(doc);
  await submit(page);
  await expect(pay(page)).toContainText('₹0.00 is now owed');
  expect(await recorded(doc)).toBe(before);
});

test('on an invoice, the balance is read anew on the press, not from a read already on its way', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const doc: Doc = { partyId: dealerId, kind: 'receipt', table: 'invoices', id: (await invoiceFor(setup, '1')).id };
  await page.goto(`/sales/invoices/${doc.id}`);
  await expect(open(page)).toBeVisible();
  // The page's own refresh is answered now, before the other payment, and arrives late.
  const statement = /\/api\/parties\/[^/]+\/statement/;
  let first = true;
  let answered = () => {};
  const held = new Promise<void>((done) => { answered = done; });
  await page.route(statement, async (route) => {
    if (!first) return route.continue();
    first = false;
    const response = await route.fetch();
    answered();
    await new Promise((done) => setTimeout(done, 4_000));
    await route.fulfill({ response }).catch(() => undefined); // already cancelled by the page
  });
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await held;
  await elsewhere(browser, baseURL!, doc, '500.00');
  await open(page).click();
  await expect(amountBox(page)).toHaveValue('550.00', { timeout: 10_000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.keyboard.press('Escape');

  // Nothing left: said, and no form.
  await elsewhere(browser, baseURL!, doc, '550.00');
  await open(page).click();
  // Said in the message at the corner, seen wherever the page is scrolled.
  await expect(page.getByRole('status').filter({ hasText: 'Nothing is owed' })).toBeInViewport();
  await expect(pay(page)).toHaveCount(0);
});

test('on an invoice, a balance that drops while the form is open is told before money is recorded', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const doc: Doc = { partyId: dealerId, kind: 'receipt', table: 'invoices', id: (await invoiceFor(setup, '1')).id };
  await page.goto(`/sales/invoices/${doc.id}`);
  await open(page).click();
  await expect(amountBox(page)).toHaveValue('1050.00');
  await account(page, /bank/i);
  await elsewhere(browser, baseURL!, doc, '500.00');
  const before = await recorded(doc);
  await submit(page);
  await expect(pay(page)).toContainText('₹550.00 is now owed');
  await expect(amountBox(page)).toHaveValue('1050.00');
  expect(await recorded(doc)).toBe(before);
  // Pressed again, it was really received: recorded, what is owed applied, the rest left on account.
  await submit(page);
  await expect(pay(page)).toHaveCount(0);
  await expect(fact(page, 'Amount due')).toHaveText('₹0.00');
  expect(await recorded(doc)).toBe(before + 1);
  await expect(main(page).getByText(/money not yet applied: receipt .*₹500\.00 left/)).toBeVisible();
});

test('on a bill, the balance is read anew, on the press and again before money is recorded', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const r = setup;
  const supplierId = (await api<{ id: string }>(r, 'post', '/parties', { name: `Pay supplier ${u}`, kinds: ['supplier'], gstin: GSTIN, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  const rejects = (await api<{ id: string }>(r, 'post', '/stock/locations', { code: `PAYR-${u}`, name: `Pay rejects ${u}`, kind: 'rejected' })).id;
  const order = await api<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null,
    lines: [{ itemId, qty: '1.000', rate: '1000.00' }] });
  const asked = await api<{ approvalId: string | null; versionHash: string | null }>(r, 'post', `/purchasing/orders/${order.id}/place`, {});
  if (asked.approvalId !== null) {
    const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
    await api(owner.request, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash });
    await owner.close();
  }
  const poLineId = (await api<{ lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${order.id}`)).lines[0]!.id;
  const receipt = await api<{ id: string }>(r, 'post', '/purchasing/receipts', { orderId: order.id, businessDate: today, locationId, rejectsLocationId: rejects,
    supplierRef: null, notes: null, lines: [{ orderLineId: poLineId, received: '1.000' }] });
  const receiptLineId = (await api<{ lines: { id: string }[] }>(r, 'get', `/purchasing/receipts/${receipt.id}`)).lines[0]!.id;
  // A second person checks the goods (D-029).
  const checker = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  await api(checker.request, 'post', `/purchasing/receipts/${receipt.id}/post`, { lines: [{ lineId: receiptLineId, batches: [{ batchNo: null, accepted: '1.000', rejected: '0.000' }],
    rejectReason: null, serials: [] }] });
  await checker.close();
  const bill = await api<{ id: string }>(r, 'post', '/purchasing/bills', { supplierId, businessDate: today, supplierInvoiceNumber: `PB-${u}`, supplierInvoiceDate: today,
    supplierGstin: GSTIN, statedTotal: '1050.00', fileId: await seedReadyFile('purchase_bill'), notes: null,
    lines: [{ kind: 'goods', poLineId, receiptLineId, qty: '1.000', rate: '1000.00' }] });
  await api(r, 'post', `/purchasing/bills/${bill.id}/post`, {});
  const doc: Doc = { partyId: supplierId, kind: 'payment', table: 'purchase_bills', id: bill.id };

  await page.goto(`/purchases/bills/${bill.id}`);
  await expect(open(page)).toBeVisible();
  await elsewhere(browser, baseURL!, doc, '500.00');
  await open(page).click();
  await expect(amountBox(page)).toHaveValue('550.00');
  await account(page, /bank/i);
  await elsewhere(browser, baseURL!, doc, '550.00');
  const before = await recorded(doc);
  await submit(page);
  await expect(pay(page)).toContainText('₹0.00 is now owed');
  expect(await recorded(doc)).toBe(before);
  // Said once and pressed again: a payment on account, applied to nothing.
  await submit(page);
  await expect(pay(page)).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'is recorded' }).first()).toBeAttached();
  expect(await recorded(doc)).toBe(before + 1);
});

const statementRead = /\/api\/parties\/[^/]+\/statement/;

test('cancelling while the second read is out records nothing', async ({ page }) => {
  test.setTimeout(120_000);
  const doc: Doc = { partyId: dealerId, kind: 'receipt', table: 'invoices', id: (await invoiceFor(setup, '1')).id };
  await page.goto(`/sales/invoices/${doc.id}`);
  await open(page).click();
  await account(page, /bank/i);
  const before = await recorded(doc);
  let release = () => {};
  const released = new Promise<void>((done) => { release = done; });
  await page.route(statementRead, async (route) => {
    await released;
    await route.continue();
  });
  const asked = page.waitForRequest(statementRead);
  await submit(page);
  await asked;
  await pay(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(pay(page)).toHaveCount(0);
  const answered = page.waitForResponse(statementRead);
  release();
  await answered;
  // Time for a save that shouldn't happen to reach the server.
  await page.waitForTimeout(2_000);
  expect(await recorded(doc)).toBe(before);
  await expect(pay(page)).toHaveCount(0);
});

test('another bill’s balance that drops is named as such, and nothing is recorded', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const doc: Doc = { partyId: dealerId, kind: 'receipt', table: 'invoices', id: (await invoiceFor(setup, '1')).id };
  const next = await invoiceFor(setup, '1');
  await page.goto(`/sales/invoices/${doc.id}`);
  await open(page).click();
  await amountBox(page).fill('2100.00');
  const box = pay(page).getByLabel(new RegExp(`^Pay ${next.number}`));
  await box.fill('1050.00');
  await account(page, /bank/i);
  await elsewhere(browser, baseURL!, { ...doc, id: next.id }, '500.00');
  const before = await recorded(doc);
  await submit(page);
  await expect(pay(page)).toContainText('Another bill’s balance changed');
  await expect(box).toHaveValue('1050.00');
  expect(await recorded(doc)).toBe(before);
});

test('a read that fails on the press is said once, keeps the keyboard, and clears on retry', async ({ page, pageProblems }) => {
  test.setTimeout(120_000);
  const doc = await invoiceFor(setup, '1');
  await page.goto(`/sales/invoices/${doc.id}`);
  await expect(open(page)).toBeVisible();
  await page.route(statementRead, (route) => route.abort());
  await open(page).click();
  const notice = main(page).getByText('These figures couldn’t be refreshed and may be out of date.');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toHaveCount(1);
  await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused();
  await expect(pay(page)).toHaveCount(0);
  await page.unroute(statementRead);
  pageProblems.splice(0);
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  await expect(open(page)).toBeVisible();
});

// RAD-269: WebKit leaves the keyboard on `main` after a press, not on the button.
test('after a failed read the heading takes the keyboard from main too, and a background failure does not scroll', async ({ page, pageProblems }) => {
  test.setTimeout(120_000);
  const doc = await invoiceFor(setup, '1');
  await page.goto(`/sales/invoices/${doc.id}`);
  await expect(open(page)).toBeVisible();
  let cuts = 0;
  const cut = () => page.route(statementRead, (route) => { cuts += 1; return route.abort(); });
  await cut();
  await open(page).click();
  await page.locator('#main').focus();
  const notice = main(page).getByText('These figures couldn’t be refreshed and may be out of date.');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused();
  // Try again fails too: its read and two retries.
  const before = cuts;
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => cuts, { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 3);
  await page.waitForTimeout(500);
  await page.unroute(statementRead);
  // Read further down: a refresh in the background that works, then one that fails, leave the page where it is.
  await page.setViewportSize({ width: 1280, height: 300 });
  const readDown = async () => {
    await page.locator('#main').evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await page.evaluate(() => window.scrollTo(0, 250));
    const y = await page.evaluate(() => window.scrollY);
    expect(y).toBeGreaterThan(100);
    return y;
  };
  let at = await readDown();
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(notice).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(at - 100);
  at = await readDown();
  await cut();
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(at - 100);
  // The reads stopped on purpose above.
  pageProblems.splice(0);
});

test('a range typed backwards in the address is no range, and the old-browser notice is not the first heading', async ({ page }) => {
  const doc = await invoiceFor(setup, '1');
  await page.goto('/sales/invoices?from=2030-01-02&to=2030-01-01');
  await expect(main(page).getByRole('row').filter({ hasText: doc.number })).toBeVisible();
  // RAD-269: Next reads the first h1 out on a page change. The notice stays a level-1 heading for who is shown it.
  await expect(page.locator('h1', { hasText: 'Please update your browser' })).toHaveCount(0);
  await expect(page.locator('.browser-floor [role="heading"][aria-level="1"]')).toHaveText('Please update your browser');
});

// auditor-3 on #721: the retry must not ask for the statement of someone who may not read it, or the notice never clears.
test.describe('without receivables:read', () => {
  // Signed out to start with: a sign-in carrying the admin's cookie would end the admin's session.
  test.use({ storageState: { cookies: [], origins: [] } });
  test('without receivables:read: the badge and no amount due; a failed refresh clears on retry', async ({ page, context, browser, baseURL, pageProblems }) => {
    const second = await invoiceFor(setup, '2');
    await elsewhere(browser, baseURL!, { partyId: dealerId, kind: 'receipt', table: 'invoices', id: second.id }, '500.00');
    await seedRole('sales_looker', 'E2E sales looker', ['sales:read', 'session:read']);
    const own = await apiSignIn(baseURL!, (await seedPerson('sales_looker')).email);
    await context.addCookies((await own.storageState()).cookies);
    await own.dispose();
    await page.goto(`/sales/invoices/${second.id}`);
    await expect(main(page).getByText('Partially paid', { exact: true })).toBeVisible();
    await expect(fact(page, 'Amount due')).toHaveCount(0);
    const read = new RegExp(`/api/sales/invoices/${second.id}($|\\?)`);
    await page.route(read, (route) => route.abort());
    // Coming back to the tab reads the invoice again.
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    const stale = main(page).getByText('These figures couldn’t be refreshed and may be out of date.');
    await expect(stale).toBeVisible({ timeout: 30_000 });
    await page.unroute(read);
    pageProblems.splice(0);
    await main(page).getByRole('button', { name: 'Try again' }).click();
    await expect(stale).toHaveCount(0);
    await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused();
    await expect(fact(page, 'Amount due')).toHaveCount(0);
    expect(pageProblems).toEqual([]);
  });
});
