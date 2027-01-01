// RAD-253, in a real browser: the Approvals page lists what waits for a person's yes, kind by kind, and only kinds they may
// decide; one kind failing to load doesn't hide the others; and a cash receipt past the day's limit, asked for by one person,
// is approved by another from that page, by keyboard at 320 px.
import { randomUUID } from 'node:crypto';
import { request, type APIRequestContext, type Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor, type Person } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.describe.configure({ mode: 'serial' });

const R = randomUUID().slice(0, 6).toUpperCase();
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const CASH = 'Cash payments over the limit to approve';
const PRICES = 'Price changes to approve';
let asker: Person;
let paymentId = '';
type State = Awaited<ReturnType<APIRequestContext['storageState']>>;
let both: State;
let cashOnly: State;
let pricesBlind: State;
let askers: State;

async function send<T>(api: APIRequestContext, path: string, data: unknown, method: 'post' | 'put' = 'post'): Promise<T> {
  const res = await api[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

async function signedIn(page: Page, state: State): Promise<void> {
  await changePerson(page, state.cookies);
}

async function press(page: Page, role: 'link' | 'button', name: string | RegExp): Promise<void> {
  const target = page.getByRole(role, { name });
  await target.focus();
  await page.keyboard.press('Enter');
}

test.beforeAll(async ({ baseURL }) => {
  await openYearFor(today);
  await seedRole('appr_both', 'E2E approves cash and prices', ['session:read', 'payments:approve', 'payments:read', 'prices:approve', 'prices:read']);
  await seedRole('appr_cash', 'E2E approves cash', ['session:read', 'payments:approve', 'payments:read']);
  // Approvers first: an account made after a request can't decide it.
  const state = async (role: string) => {
    const api = await apiSignIn(baseURL!, (await seedPerson(role)).email);
    const s = await api.storageState();
    await api.dispose();
    return s;
  };
  both = await state('appr_both');
  cashOnly = await state('appr_cash');
  await seedRole('appr_price_blind', 'E2E approves prices, cannot read them', ['session:read', 'prices:approve']);
  pricesBlind = await state('appr_price_blind');
  asker = await seedPerson('admin', { name: `E2E Asker ${R}` });
  const r = await apiSignIn(baseURL!, asker.email);
  try {
    askers = await r.storageState();
    const party = await send<{ id: string }>(r, '/parties', { name: `Approvals customer ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
    const accounts = (await (await r.get(`/api/money-accounts?input=${enc({})}`)).json()) as { items: { id: string; cash: boolean }[] };
    const receipt = await send<{ id: string; status: string }>(r, '/payments', { kind: 'receipt', partyId: party.id, businessDate: today, amount: '250000.00',
      accountId: accounts.items.find((a) => a.cash)!.id });
    expect(receipt.status).toBe('pending_approval');
    paymentId = receipt.id;
    // A price change waiting too.
    const { id: categoryId } = await send<{ id: string }>(r, '/item-categories', { name: `Approvals goods ${R}` });
    const { id: itemId } = await send<{ id: string }>(r, '/items', { sku: `AP-${R}`, name: `Approvals item ${R}`, categoryId, hsn: '8471', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
    const list = await send<{ draftId: string }>(r, '/price-lists', { name: `Approvals list ${R}`, taxInclusive: false });
    await send(r, `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '150.00' }] }, 'put');
    await send(r, `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  } finally {
    await r.dispose();
  }
});

test('a person who may approve two kinds reaches both from Home', async ({ page }) => {
  await signedIn(page, both);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Waiting for you' }).getByRole('link', { name: new RegExp(CASH) })).toBeVisible();
  await press(page, 'link', 'All approvals');
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
  await expect(page.locator('.shell-app')).toHaveText('Approvals');
  await expect(page.getByRole('table', { name: CASH })).toBeVisible();
  await expect(page.getByRole('table', { name: PRICES })).toBeVisible();
  await expect(page.getByText('Nothing is waiting.')).toBeHidden();
  await expectAccessible(page);
});

test('a person who may approve one kind sees only that one', async ({ page }) => {
  await signedIn(page, cashOnly);
  await page.goto('/approvals');
  await expect(page.getByRole('table', { name: CASH })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(1);
});

test('a price change is read on a phone without swiping', async ({ page }) => {
  await signedIn(page, both);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/approvals');
  await page.getByRole('row').filter({ hasText: `Approvals list ${R}` }).getByRole('button', { name: /^Review: / }).click();
  const changes = page.locator('.approvals-panel .kit-table-scroll');
  await expect(changes).toContainText('150');
  expect(await changes.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  // A re-read that fails takes Approve away, and the keyboard goes from it to the request's heading.
  await page.getByRole('button', { name: 'Approve', exact: true }).focus();
  await page.route((u) => u.pathname.startsWith('/api/price-lists/versions/') && u.pathname.endsWith('/changes'), (route) => route.abort('aborted'));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('alert').filter({ hasText: 'so it can’t be approved from here' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await expect(page.locator('.approvals-panel').getByRole('heading', { name: /^Sent by / })).toBeFocused();
});

test.describe('a price change that the approver may not open', () => {
  test.use({ expectedStatuses: [403] });
  test('says why, with Reject and no Approve', async ({ page }) => {
    await signedIn(page, pricesBlind);
    await page.goto('/approvals');
    await page.getByRole('table', { name: PRICES }).getByRole('row').filter({ hasText: asker.name }).getByRole('button', { name: /^Review: / }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'so it can’t be approved from here' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reject', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    // Closing Reject leaves the keyboard on Reject: still there after the moment in which it used to jump to the heading.
    const reject = page.getByRole('button', { name: 'Reject', exact: true });
    await reject.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
    await expect(reject).toBeFocused();
  });
});

test.describe('when one kind fails to load', () => {
  test.use({ expectedStatuses: [500] });
  test('it says which, and the others still show', async ({ page }) => {
    await signedIn(page, both);
    await page.route('**/api/approvals/price-list?*', (route) => route.fulfill({ status: 500, json: { code: 'internal', message: 'no' } }));
    await page.goto('/approvals');
    await expect(page.getByRole('alert').filter({ hasText: `Couldn’t load: ${PRICES}` })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('table', { name: CASH })).toBeVisible();
  });
});

test.describe('their own request', () => {
  test.use({ expectedStatuses: [422] });
  test('the person who asked is still refused here', async ({ page }) => {
    await signedIn(page, askers);
    await page.goto('/approvals');
    await press(page, 'button', new RegExp(`^Review: ${CASH}.*${asker.name}`));
    await press(page, 'button', 'Approve and post');
    const dialog = page.getByRole('dialog');
    const confirm = dialog.getByRole('button', { name: 'Approve and post' });
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('alert')).toContainText('You asked for this, so someone else decides it.');
  });
});

test('cash past the limit is approved by another person, by keyboard at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await signedIn(page, cashOnly);
  await page.goto('/approvals');
  const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  await expect(page.getByRole('table', { name: CASH })).toBeVisible();
  expect(await noSideways()).toBe(true);
  // The row says whose money it is and how much, before anything is opened.
  const row = page.getByRole('row').filter({ hasText: `Approvals customer ${R}` });
  await expect(row).toContainText('2,50,000.00');
  await expect(row).toContainText('Cash past the day’s limit');
  // Neither the amount nor Review needs the table scrolled sideways.
  expect(await page.getByRole('region', { name: CASH }).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const review = page.getByRole('button', { name: new RegExp(`^Review: ${CASH}.*${asker.name}`) });
  const box = (await review.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  await press(page, 'button', new RegExp(`^Review: ${CASH}.*${asker.name}`));
  await expect(page).toHaveURL(/\/approvals$/);
  // The opened card says whose it is and how much, so two like rows can't be mistaken.
  const card = page.getByRole('group', { name: new RegExp(`Approvals customer ${R}.*2,50,000\\.00`) });
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport();
  // Close puts the keyboard back on the row's button, which opens it again.
  await press(page, 'button', new RegExp(`^Close: ${CASH}.*${asker.name}`));
  await expect(card).toHaveCount(0);
  await expect(review).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card).toBeFocused();
  const facts = page.getByLabel('What approving posts');
  await expect(facts).toContainText(`Approvals customer ${R}`);
  await expect(facts).toContainText('2,50,000.00');
  expect(await noSideways()).toBe(true);
  await expectAccessible(page);
  // A re-read of the payment that fails takes the figures, and Approve with them; one that works brings both back.
  const paymentRead = (u: URL) => u.pathname === `/api/payments/${paymentId}`;
  await page.route(paymentRead, (route) => route.abort('aborted'));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('alert').filter({ hasText: 'so it can’t be approved from here' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Approve and post' })).toHaveCount(0);
  await page.unroute(paymentRead);
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(facts).toContainText('2,50,000.00', { timeout: 20_000 });
  await press(page, 'button', 'Approve and post');
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Approve and post' });
  await confirm.focus();
  await page.keyboard.press('Enter');
  // The panel closes with the row, so the outcome stays on the page: what was said, what it was about, and the way to it.
  const outcome = page.getByRole('main').locator('.approvals-outcome');
  await expect(outcome).toBeVisible();
  await expect(outcome).toContainText('Approved: the payment is posted');
  await expect(outcome).toContainText(`Approvals customer ${R}`);
  await expect(outcome.getByRole('link')).toHaveAttribute('href', `/accounts/payments/${paymentId}`);
  // The row leaves, its panel closes, and the keyboard isn't left on the body.
  await expect(row).toHaveCount(0);
  await expect(facts).toHaveCount(0);
  // The keyboard is on the queue's table, or on the page title when the queue has gone.
  await expect(page.locator('h1:focus, .kit-table-scroll:focus')).toHaveCount(1);
  expect(await noSideways()).toBe(true);
  const paid = (await (await page.request.get(`/api/payments/${paymentId}?input=${enc({ id: paymentId })}`)).json()) as { status: string };
  expect(paid.status).toBe('posted');
});

test('a person who may only approve payroll reaches Pay approvals from the menu, and is told when pay can’t be read', async ({ page, baseURL }) => {
  await seedRole('appr_month', 'E2E approves payroll', ['session:read', 'payroll:approve', 'pay:read']);
  await seedRole('appr_month_blind', 'E2E approves payroll, no pay', ['session:read', 'payroll:approve']);
  const open = async (role: string) => {
    const api = await apiSignIn(baseURL!, (await seedPerson(role)).email);
    await signedIn(page, await api.storageState());
    await api.dispose();
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'People' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Pay approvals' })).toBeVisible();
  };
  await open('appr_month');
  await expect(page.getByRole('table', { name: 'Payroll months waiting' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(3); // salaries and banks are approved with payroll:approve too (D-109)
  await open('appr_month_blind');
  await expect(page.getByText(/needs pay-reading rights/)).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  // Approvals says it too, to someone who has other kinds to decide.
  await seedRole('appr_month_blind', 'E2E approves payroll, no pay', ['session:read', 'payroll:approve', 'payments:approve', 'payments:read']);
  await page.goto('/approvals');
  await expect(page.getByText(/needs pay-reading rights/)).toBeVisible();
});

test.describe('a request someone else decides while Review is open', () => {
  test.use({ expectedStatuses: [409, 422] });
  test('is refused in today’s words, then said on the page with the typed reason kept', async ({ page, baseURL }) => {
    const second = `Approvals second ${R}`;
    const headers = { origin: new URL(baseURL!).origin };
    const r = await request.newContext({ baseURL: baseURL!, storageState: askers, extraHTTPHeaders: headers });
    const other = await request.newContext({ baseURL: baseURL!, storageState: both, extraHTTPHeaders: headers });
    try {
      const party = await send<{ id: string }>(r, '/parties', { name: second, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const accounts = (await (await r.get(`/api/money-accounts?input=${enc({})}`)).json()) as { items: { id: string; cash: boolean }[] };
      const receipt = await send<{ id: string }>(r, '/payments', { kind: 'receipt', partyId: party.id, businessDate: today, amount: '260000.00',
        accountId: accounts.items.find((a) => a.cash)!.id });
      await signedIn(page, cashOnly);
      await page.goto('/approvals');
      const review = page.getByRole('row').filter({ hasText: second }).getByRole('button', { name: /^Review: / });
      await review.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByLabel('What approving posts')).toContainText('2,60,000.00');
      await press(page, 'button', 'Reject');
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('textbox').fill('E2E: a reason to copy');
      const listed = await other.get(`/api/approvals/cash-limit?input=${enc({ filter: {}, limit: 100 })}`);
      expect(listed.status(), await listed.text()).toBe(200);
      const queue = (await listed.json()) as { items: { id: string; recordId: string }[] };
      await send(other, `/approvals/cash-limit/${queue.items.find((i) => i.recordId === receipt.id)!.id}/decision`, { decision: 'reject', reason: 'E2E: decided elsewhere' });
      await dialog.getByRole('button', { name: 'Reject' }).focus();
      await page.keyboard.press('Enter');
      await expect(dialog.getByRole('alert')).toContainText('This was already decided.');
      // Without a reload the row goes and the card says so; the typed reason stays. (The notice, not the corner message.)
      const notice = page.locator('.approvals-panel .admin-notice');
      await expect(notice).toContainText('Someone else has rejected this.');
      await expect(page.getByRole('row').filter({ hasText: second })).toHaveCount(0);
      await expect(dialog.getByRole('textbox')).toHaveValue('E2E: a reason to copy');
      // The reason is typed and was not sent, so closing asks first (RAD-277).
      const asked: string[] = [];
      page.once('dialog', (d) => { asked.push(d.message()); void d.accept(); });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(asked).toEqual(['Leave without saving? What you typed will be lost.']);
      // The closed window moves focus to the heading a moment later: wait, or Enter on Close lands on the heading.
      await expect(page.locator('.approvals-panel').getByRole('heading', { name: /^Asked by / })).toBeFocused();
      await press(page, 'button', 'Close');
      await expect(page.locator('.approvals-panel')).toHaveCount(0);
    } finally {
      await r.dispose();
      await other.dispose();
    }
  });

  // Sales has a review of its own, so it is tried too.
  test('an order override decided by someone else leaves its row and is said', async ({ page, browser, baseURL }) => {
    const buyer = `Approvals order ${R}`;
    await seedRole('appr_sales', 'E2E approves overrides', ['session:read', 'sales:override', 'sales:read']);
    // The approver first: an account made after a request can't decide it.
    const mine = await apiSignIn(baseURL!, (await seedPerson('appr_sales')).email);
    const state = await mine.storageState();
    await mine.dispose();
    const r = await request.newContext({ baseURL: baseURL!, storageState: askers, extraHTTPHeaders: { origin: new URL(baseURL!).origin } });
    const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
    try {
      await send(r, '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }, 'put');
      const { id: categoryId } = await send<{ id: string }>(r, '/item-categories', { name: `Approvals toys ${R}` });
      const { id: itemId } = await send<{ id: string }>(r, '/items', { sku: `AO-${R}`, name: `Approvals toy ${R}`, categoryId, hsn: '9503', unit: 'NOS',
        barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
      const { id: partyId } = await send<{ id: string }>(r, '/parties', { name: buyer, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: orderId } = await send<{ id: string }>(r, '/sales/orders', { partyId, businessDate: today, notes: null,
        lines: [{ itemId, qty: '1', rate: '150', discountPercent: '0' }] });
      const asked = await send<{ id: string }>(r, `/sales/orders/${orderId}/override`, { id: orderId });
      await signedIn(page, state);
      await page.goto('/approvals');
      await page.getByRole('row').filter({ hasText: buyer }).getByRole('button', { name: /^Review: / }).click();
      await press(page, 'button', 'Reject');
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('textbox').fill('E2E: a reason to copy');
      const decided = await owner.request.post(`/api/approvals/sales-order-override/${asked.id}/decision`, {
        data: { id: asked.id, decision: 'reject', reason: 'E2E: decided elsewhere' }, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin } });
      expect(decided.status(), await decided.text()).toBe(200);
      await dialog.getByRole('button', { name: 'Reject' }).click();
      await expect(dialog.getByRole('alert')).toContainText('Someone has already decided this.');
      await expect(page.locator('.approvals-panel .admin-notice')).toContainText('Someone else has rejected this.');
      await expect(page.getByRole('row').filter({ hasText: buyer })).toHaveCount(0);
      await expect(dialog.getByRole('textbox')).toHaveValue('E2E: a reason to copy');
    } finally {
      await r.dispose();
      await owner.close();
    }
  });
});
