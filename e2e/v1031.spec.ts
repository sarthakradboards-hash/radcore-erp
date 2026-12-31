// Test round only, never merged (RAD-277, #1031). The seed is quick-bill.spec.ts's own. Made-up data.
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

const N = (what: string, v: unknown) => console.log(`V1031 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const quiet = (had: string[], n: number) => { const mine = had.splice(n).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); had.push(...mine); };
const HOLD = 'Hold for approval';
const pay = (page: Page, n = 1) => page.getByRole('group', { name: new RegExp(`^Payment ${n}:`) }).getByLabel('Amount');
test.describe('1031 the hold choice', () => {
  test.use({ storageState: stateFor('admin'), expectedStatuses: [422] });
  test('1031-1 refused for a balance, paid in full: Validate is back and posts; short again: hold is back', async ({ page }) => {
    test.setTimeout(120_000); await startBill(page, '100.00', '1'); await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await pay(page).fill('10.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹95.00');
    await btn(page, 'Validate').click(); await expect(page.getByRole('alert').filter({ hasText: 'pays the whole bill' })).toBeVisible(); await expect(btn(page, HOLD)).toBeVisible();
    await pay(page).fill('105.00'); await expect(btn(page, 'Validate')).toBeVisible(); await expect(btn(page, HOLD)).toHaveCount(0); N('paid in full, alerts left', await page.locator('#main').getByRole('alert').allInnerTexts());
    await pay(page).fill('20.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹85.00'); await expect(btn(page, HOLD)).toBeVisible();
    await pay(page).fill('105.00'); await btn(page, 'Validate').click(); await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible(); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  });
  test('1031-2 a price that needs approval stays a hold though the bill is paid in full', async ({ page }) => {
    test.setTimeout(120_000); await startBill(page, '90.00', '1'); await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await pay(page).fill('95.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
    const save = page.getByRole('button', { name: /^(Validate|Hold for approval)$/ }); N('before pressing', await save.innerText()); await save.click();
    if (await btn(page, HOLD).count() === 0) await expect(btn(page, HOLD)).toBeVisible(); N('after', await page.locator('#main').getByRole('alert').allInnerTexts()); await pay(page).fill('90.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹5.00'); await expect(btn(page, HOLD)).toBeVisible(); await pay(page).fill('95.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00'); await expect(btn(page, HOLD)).toBeVisible(); await expect(btn(page, 'Validate')).toHaveCount(0);
  });
});
for (const width of [320, 390]) test(`1031-3 at ${width} px: scrolled away by wheel or finger stays; a new payment box, a tab and typing come above the bar`, async ({ page, pageProblems }) => {
  test.setTimeout(120_000); await page.setViewportSize({ width, height: 640 }); await startBill(page, '100.00'); const rate = page.getByRole('group', { name: PLAIN }).getByLabel('Rate before GST'), found: string[] = [];
  const grow = (px: number) => page.evaluate((h) => { const d = document.createElement('div'); d.className = 'made-up'; d.style.blockSize = `${h}px`; document.querySelector('.bill')!.append(d); return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))); }, px), y = () => page.evaluate(() => Math.round(scrollY));
  const clear = async (what: string) => { await page.waitForTimeout(900); const m = await page.evaluate(() => { const a = document.activeElement as HTMLElement, b = a.getBoundingClientRect(), bar = document.querySelector('.kit-save-bar')!.getBoundingClientRect(), top = document.querySelector('.shell-header')?.getBoundingClientRect(); return { name: a.getAttribute('name') ?? a.textContent?.slice(0, 30), top: Math.round(b.top), bottom: Math.round(b.bottom), bar: Math.round(bar.top), head: Math.round(top?.bottom ?? 0), screen: innerHeight }; }); N(`${width} ${what}`, m); if (m.bottom > m.bar || m.top < m.head - 20) found.push(`${what}: ${JSON.stringify(m)}`); };
  // The finger: a real touch exists only in Chromium's emulation, so the page is told of one and then scrolled.
  await rate.focus(); await grow(1500); await page.evaluate(() => { document.querySelector('.bill')!.dispatchEvent(new Event('touchmove', { bubbles: true })); window.scrollTo(0, document.documentElement.scrollHeight); }); await page.waitForTimeout(300); const at = await y(); await grow(700); await page.waitForTimeout(300); N(`${width} finger`, [at, await y()]); if (await y() < at) found.push(`finger: pulled back from ${at} to ${await y()}`);
  // Typing takes the box up again.
  await page.keyboard.press('End'); await page.keyboard.type('1'); await clear('typed after scrolling away'); await page.keyboard.press('Backspace');
  await page.mouse.move(width / 2, 300); await page.mouse.wheel(0, 2500); await page.waitForTimeout(400); const far = await y(); await grow(300); await page.waitForTimeout(300); N(`${width} wheel`, [far, await y()]); if (await y() < far) found.push(`wheel: pulled back from ${far} to ${await y()}`);
  await page.evaluate(() => document.querySelectorAll('.made-up').forEach((e) => e.remove())); await rate.blur(); await rate.focus(); await clear('focused again');
  await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await clear('after Add cash'); await btn(page, 'Add UPI').click(); await clear('after Add UPI');
  await page.mouse.wheel(0, -2500); await page.waitForTimeout(300); await btn(page, 'Add cash').first().click(); await clear('a third payment after scrolling away'); const n = pageProblems.length; await page.screenshot({ path: test.info().outputPath(`third-${width}.png`) }); await page.waitForTimeout(150); quiet(pageProblems, n);
  expect(found).toEqual([]);
});
