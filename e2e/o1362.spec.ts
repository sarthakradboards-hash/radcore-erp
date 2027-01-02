// Test round only, never merged (RAD-278): billing by keyboard, scans, hold by default, Create asking first, the address hint, the statement's Register payment, a missing picture, no commission. Made-up data.
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, focused, main, narrow, seedSales, today } from './o1334help.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';
import { receiveStock } from './seed-stock.ts';
test.use({ actionTimeout: 20_000 }); test.describe.configure({ mode: 'default', timeout: 240_000 });
const N = (what: string, v: unknown) => console.log(`V1362 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const be = async (page: Page, api: APIRequestContext) => { await page.context().clearCookies(); await page.context().addCookies((await api.storageState()).cookies); };
const get = <T,>(path: string, id: string) => call<T>(r, 'get', `${path}/${id}?input=${enc({ id })}`);
const fact = (page: Page, term: string) => main(page).locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search or scan' });
const nothing = (page: Page) => page.getByRole('alert').filter({ hasText: 'Nothing added for' });
const lines = (page: Page) => page.locator('.bill-line');
const submit = (page: Page) => page.locator('.kit-save-bar button[type="submit"]');
const hold = (page: Page) => page.getByRole('radio', { name: 'Hold it for approval, then complete' });
const COUNTER = ['session:read', 'items:read', 'stock:read', 'prices:read', 'parties:read', 'parties:write', 'parties:contact', 'company:read', 'money_accounts:read', 'locations:read', 'sales:read', 'sales:write',
  'deliveries:write', 'invoices:write', 'invoices:share', 'receipts:print'];
let s: Awaited<ReturnType<typeof seedSales>>, r: APIRequestContext, o: APIRequestContext, till: APIRequestContext, baseUrl = '', PLACE = '', BELL = '', SCOOTER = '', BARCODE = '', bell = '', scooter = '', full = '', bare = '', gst = '', CREDIT = '', placeId = '', rideBatch = '', serials: string[] = [];
const onlyTile = (page: Page) => expect(page.locator('.quick-tile')).toHaveCount(1);

/** Presses a key until the control has the cursor, as a person would; how many it took. */
async function tabTo(page: Page, to: Locator, key = 'Tab', max = 60): Promise<number> {
  const way: string[] = [];
  for (let n = 0; n <= max; n += 1) {
    if (await to.count() === 1 && await to.evaluate((el) => el === document.activeElement)) return n;
    await page.keyboard.press(key); way.push(await focused(page));
  }
  throw new Error(`${to.toString()} not reached by ${key}: ${way.join(' > ')}`);
}
/** Chooses in a select by typing its words, as at a real keyboard. */
async function chooseTyped(page: Page, box: Locator, label: string) {
  await page.keyboard.type(label, { delay: 20 });
  const has = await box.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent ?? '');
  if (has !== label) { N('the select did not take typed words', { has }); await box.selectOption({ label }); }
}
const party = async (name: string, more: object = {}) => (await call<{ id: string }>(r, 'post', '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
  addressLine1: null, addressLine2: null, city: null, pincode: null, ...more })).id;
const draft = async (partyId: string, rate: string, itemId = bell) => (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: [{ itemId, qty: '1', rate, discountPercent: '0' }] })).id;
/** Confirms an order, by the owner's approval where a check asks for one. */
async function confirm(id: string) {
  const press = () => r.post(`/api/sales/orders/${id}/confirm`, { data: { id }, headers: { 'idempotency-key': crypto.randomUUID(), origin: baseUrl } });
  if ((await press()).ok()) return;
  await call(r, 'post', `/sales/orders/${id}/override`, { id });
  const ask = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/sales-order-override?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === id)!.id;
  const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/sales-order-override/${ask}?input=${enc({ id: ask })}`);
  await call(o, 'post', `/approvals/sales-order-override/${ask}/decision`, { id: ask, decision: 'approve', versionHash });
  const again = await press(); expect(again.ok(), await again.text()).toBe(true);
}
const setting = (key: string, value: unknown) => call(r, 'put', `/settings/${key}`, { value, reason: 'E2E: this round' });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000); baseUrl = `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`; s = await seedSales(browser, baseURL!); const { u } = s;
  r = await apiSignIn(baseURL!, (await seedPerson('admin')).email); o = await apiSignIn(baseURL!, (await seedPerson('owner')).email);
  await seedRole('till_keys', 'E2E till', COUNTER); till = await apiSignIn(baseURL!, (await seedPerson('till_keys')).email);
  const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `Aa goods ${u}` });
  const item = async (sku: string, name: string, barcode: string | null = null, serialised = false) => (await call<{ id: string }>(r, 'post', '/items', { sku, name, categoryId, hsn: '9503', unit: 'NOS', barcode, serialised, hasChassis: serialised, purchasePrice: '30' })).id;
  PLACE = `Keys store ${u}`; BELL = `Kappa bell ${u}`; SCOOTER = `Kappa ride ${u}`; BARCODE = `8901${String(Date.now()).slice(-9)}`;
  // The bell's SKU is part of six others', all before it by name.
  bell = await item(`KB-${u}-1`, BELL, BARCODE); scooter = await item(`KS-${u}`, SCOOTER, null, true);
  for (const n of [1, 2, 3, 4, 5, 6]) await item(`KB-${u}-1${n}`, `Aardvark hook ${n} ${u}`);
  const { id: place } = await call<{ id: string }>(r, 'post', '/stock/locations', { code: `KY-${u}`, name: PLACE, kind: 'store' });
  const chassis = [1, 2, 3].map((n) => `MA7${u}${n}`); serials = chassis.map((c) => `S${c}`);
  placeId = place; rideBatch = (await receiveStock([{ itemId: bell, qty: '90', rate: '30' }, { itemId: scooter, qty: '3', rate: '30', units: chassis.map((c) => ({ serialNo: `S${c}`, chassisNo: c })) }], place, today))[scooter]!;
  const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Keys list ${u}`, taxInclusive: false });
  await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: bell, rate: '100.00' }, { itemId: scooter, rate: '60000.00' }] });
  await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const ask = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === list.draftId)!.id;
  const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/price-list/${ask}?input=${enc({ id: ask })}`);
  await call(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); await setting('sales.default_price_list', list.id);
  const first14 = `27AAAAA${String(Date.now()).slice(-4)}A1Z`;
  full = await party(`Full buyer ${u}`, { addressLine1: '12 Sample Road', city: 'Pune', pincode: '411001' }); bare = await party(`Bare buyer ${u}`); gst = await party(`Firm buyer ${u}`, { gstin: `${first14}${gstinCheckChar(first14)}` });
  CREDIT = `Credit buyer ${u}`; const credit = await party(CREDIT, { addressLine1: '12 Sample Road', city: 'Pune', pincode: '411001' });
  await call(r, 'put', `/parties/${credit}/credit`, { id: credit, creditDays: 30, creditLimit: '900000.00', reason: 'E2E: terms' });
});
test.afterAll(async () => { await r?.dispose(); await o?.dispose(); await till?.dispose(); });

test('keys: a quick bill from load to paid, and the next one', async ({ page, browserName }) => {
  await be(page, till); await page.goto('/sales/quick-bill'); await expect(search(page)).toBeFocused();
  const place = page.getByLabel('Goods leave from'), steps: Record<string, number> = {};
  steps['back to the place'] = await tabTo(page, place, 'Shift+Tab'); await chooseTyped(page, place, PLACE); await expect(place.locator('option:checked')).toHaveText(PLACE); steps['place to search'] = await tabTo(page, search(page));
  await page.keyboard.type(BELL, { delay: 30 }); await onlyTile(page); await page.keyboard.press('Enter');
  const line = page.getByRole('group', { name: BELL }); await expect(line.getByLabel('Quantity')).toHaveValue('1'); await expect(search(page)).toBeFocused(); await expect(search(page)).toHaveValue(''); await expect(line.getByLabel('Rate before GST')).toHaveValue('100.00');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  const skip = page.getByRole('link', { name: 'Skip to the ticket' }); steps['search to skip link'] = await tabTo(page, skip, 'Tab', 6); await expect(skip).toBeInViewport();
  if (browserName === 'chromium') { N('skip link looks', await skip.evaluate((el) => { const b = el.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), getComputedStyle(el).outlineStyle]; })); await narrow(page); await skip.focus(); }
  await page.keyboard.press('Enter'); await expect(page.getByRole('heading', { name: 'Ticket', level: 2 })).toBeFocused();
  steps['ticket to Go to payment'] = await tabTo(page, btn(page, 'Go to payment'), 'Tab', 15); await page.keyboard.press('Enter'); await expect(page.getByRole('heading', { name: 'Payment', exact: true, level: 2 })).toBeFocused();
  steps['payment to Add cash'] = await tabTo(page, btn(page, 'Add cash'), 'Tab', 10); await page.keyboard.press('Enter'); await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('105.00'); N('after Add cash the cursor is on', await focused(page));
  await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00'); steps['cash to Validate'] = await tabTo(page, btn(page, 'Validate')); await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible(); await expect(page.getByRole('heading', { level: 1 })).toBeFocused(); await expect(fact(page, 'Total')).toHaveText('₹105.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  steps['bill to the next'] = await tabTo(page, btn(page, 'Start another bill')); await page.keyboard.press('Enter'); await expect(search(page)).toBeFocused(); await expect(lines(page)).toHaveCount(0);
  // The next bill's box works at once: a scan goes in it.
  await page.keyboard.type(BARCODE); await page.keyboard.press('Enter'); await expect(lines(page)).toHaveCount(1); N('quick bill, Tabs', steps);
});

test('keys: a new invoice from load to paid', async ({ page }) => {
  await be(page, till); await page.goto('/sales/invoices/new-items'); const who = page.getByRole('combobox', { name: 'Customer', exact: true }); await expect(who).toBeVisible(); await page.waitForTimeout(1000); N('New invoice opens with the cursor on', await focused(page));
  const steps: Record<string, number> = {}; steps['load to customer'] = await tabTo(page, who, 'Tab', 90); await page.keyboard.type(CREDIT, { delay: 30 }); await expect(page.getByRole('option', { name: CREDIT, exact: true })).toBeVisible(); await page.keyboard.press('Enter'); await expect(who).toHaveValue(CREDIT);
  const place = page.getByLabel('Goods leave from'); steps['customer to place'] = await tabTo(page, place); await chooseTyped(page, place, PLACE); steps['place to search'] = await tabTo(page, search(page));
  await page.keyboard.type(BELL, { delay: 30 }); await onlyTile(page); await page.keyboard.press('Enter'); await expect(page.getByRole('group', { name: BELL }).getByLabel('Rate before GST')).toHaveValue('100.00'); await expect(search(page)).toBeFocused();
  // Every tile is back, and the ticket is still a few keys away.
  await expect.poll(() => page.locator('.quick-tile').count()).toBeGreaterThan(5); const skip = page.getByRole('link', { name: 'Skip to the ticket' }); steps['search to skip link'] = await tabTo(page, skip, 'Tab', 6); await page.keyboard.press('Enter'); await expect(page.getByRole('heading', { name: 'Ticket', level: 2 })).toBeFocused();
  steps['ticket to Add cash'] = await tabTo(page, btn(page, 'Add cash')); await page.keyboard.press('Enter'); await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).toHaveValue('105.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  steps['cash to Save'] = await tabTo(page, btn(page, 'Save the invoice')); await page.keyboard.press('Enter'); await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/); await expect(main(page).getByText('Paid', { exact: true }).first()).toBeVisible(); N('new invoice, Tabs', steps);
});

test('keys: Enter with one match, with several and with none', async ({ page }) => {
  const { u } = s; let saves = 0; page.on('request', (q) => { if (q.method() === 'POST' && q.url().endsWith('/api/sales/quick-bills')) saves += 1; });
  page.on('dialog', (d) => void d.accept());
  for (const path of ['/sales/quick-bill', '/sales/invoices/new-items']) {
    await be(page, till); await page.goto(path); await search(page).focus(); await page.keyboard.press('Enter'); await expect(nothing(page)).toHaveCount(0);
    for (const n of ['1', '2']) { await page.keyboard.type(`kappa bell ${u.toLowerCase()}`, { delay: 30 }); await onlyTile(page); await page.keyboard.press('Enter'); await expect(page.getByRole('group', { name: BELL }).getByLabel('Quantity')).toHaveValue(n); await expect(nothing(page)).toHaveCount(0); }
    await page.keyboard.type(`hook ${u}`, { delay: 30 }); await expect(page.locator('.quick-tile')).toHaveCount(5 + 1); await page.keyboard.press('Enter'); await expect(nothing(page)).toBeVisible(); await expect(page.locator('.quick-tile')).toHaveCount(6); await expect(lines(page)).toHaveCount(1);
    await expect(search(page)).toHaveValue(`hook ${u}`); expect(await search(page).evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!)), 'what is typed next replaces it').toBe(`hook ${u}`);
    await page.keyboard.type(`zz${u}`, { delay: 30 }); await expect(page.getByText('No product matches.')).toBeVisible(); await page.keyboard.press('Enter'); await expect(nothing(page)).toContainText(`zz${u}`); N(`${path} none reads`, [await nothing(page).innerText(), await page.getByText('No product matches.').count()]); await expect(lines(page)).toHaveCount(1);
    await page.keyboard.type(BARCODE); await page.keyboard.press('Enter'); await expect(page.getByRole('group', { name: BELL }).getByLabel('Quantity')).toHaveValue('3'); await expect(nothing(page)).toHaveCount(0);
  }
  expect(saves).toBe(0);
});

test('keys: scans, an exact code and one that is only part of another', async ({ page }) => {
  const { u } = s; await be(page, till); await page.goto('/sales/quick-bill'); await expect(search(page)).toBeFocused(); const qty = page.getByRole('group', { name: BELL }).getByLabel('Quantity');
  const scan = async (code: string) => { await page.keyboard.type(code, { delay: 4 }); await page.keyboard.press('Enter'); };
  await scan(BARCODE); await expect(qty).toHaveValue('1'); await scan(BARCODE); await scan(BARCODE); await expect(qty).toHaveValue('3');
  // Parts of a code, each found as the only tile or not at all: nothing is added, with a pause or without.
  for (const part of [`KS-${u.slice(0, 5)}`, BARCODE.slice(0, 9), `KB-${u}-`]) {
    await scan(part); await expect(nothing(page), part).toContainText(part); await page.waitForTimeout(900); N(`part ${part.replace(u, 'U')}`, { tiles: await page.locator('.quick-tile').count() }); await page.keyboard.press('Enter'); await page.waitForTimeout(900); await expect(nothing(page), `${part}, paused`).toContainText(part); await expect(lines(page), part).toHaveCount(1); await expect(qty).toHaveValue('3');
  }
  // A short code whole on one item and part of six others adds its own item, and never one of the others.
  await scan(`KB-${u}-1`); await page.waitForTimeout(2000); N('exact code inside six others', { qty: await qty.inputValue(), lines: await lines(page).count(), said: await nothing(page).allInnerTexts() }); await expect(lines(page)).toHaveCount(1); await expect.soft(qty, 'the exact code adds its item').toHaveValue('4');
  await search(page).fill(''); await scan(`KB-${u}-13`); await expect(page.getByRole('group', { name: `Aardvark hook 3 ${u}` })).toBeVisible(); await expect(lines(page)).toHaveCount(2);
});

test('keys: Create asks before it makes a customer', async ({ page, browserName }) => {
  const { u } = s, name = `Nova ${u}`, made: string[] = []; page.on('request', (q) => { if (q.method() === 'POST' && q.url().endsWith('/api/parties')) made.push(q.postData() ?? ''); });
  await be(page, till); await page.goto('/sales/invoices/new-items'); const who = page.getByRole('combobox', { name: 'Customer', exact: true }), box = page.getByRole('dialog', { name: `Add “${name}” as a new customer?` }); await who.focus();
  await page.keyboard.type(name, { delay: 30 }); await expect(page.getByRole('option', { name: `Create “${name}”` })).toBeVisible(); await page.keyboard.press('Enter'); await expect(box).toBeVisible(); await page.waitForTimeout(500); N('confirm reads', (await box.innerText()).replaceAll('\n', ' | ')); N('confirm opens with the cursor on', await focused(page)); expect(made).toEqual([]);
  if (browserName === 'chromium') { await narrow(page); }
  await page.keyboard.press('Escape'); await expect(box).toHaveCount(0); expect(made).toEqual([]); await expect(who).toBeFocused(); N('after Escape the box holds', await who.inputValue());
  // Enter pressed twice by a hurried hand.
  if (await who.inputValue() === '') await page.keyboard.type(name, { delay: 30 }); else await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: `Create “${name}”` })).toBeVisible(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); N('Enter twice', { made: made.length, open: await box.count(), cursor: await focused(page) }); expect(made, 'two Enters make nobody').toEqual([]);
  if (await box.count() === 0) { await who.focus(); await page.keyboard.press('ArrowDown'); await expect(page.getByRole('option', { name: `Create “${name}”` })).toBeVisible(); await page.keyboard.press('Enter'); await expect(box).toBeVisible(); }
  await tabTo(page, box.getByRole('button', { name: 'Add customer' }), 'Tab', 5); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await expect(who).toHaveValue(name); await expect(box).toHaveCount(0); expect(made).toHaveLength(1); N('after adding the cursor is on', await focused(page));
});

test('hold is chosen when an approval is needed, and only then', async ({ page, pageProblems }) => {
  await be(page, till); await page.goto('/sales/quick-bill'); await page.getByLabel('Goods leave from').selectOption({ label: PLACE }); await search(page).fill(BARCODE); await search(page).press('Enter');
  const rate = page.getByRole('group', { name: BELL }).getByLabel('Rate before GST'); await expect(rate).toHaveValue('100.00'); await rate.fill('10.00'); await expect(page.locator('.bill-total')).toContainText('10.50'); await btn(page, 'Go to payment').click();
  await expect(hold(page)).toBeChecked(); await expect(submit(page)).toHaveText('Hold for approval'); await btn(page, 'Add cash').click(); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00'); await expect(hold(page), 'paid in full, still below cost').toBeChecked(); await narrow(page);
  // Someone who wants to save anyway keeps that choice while the figures are read again.
  await page.getByRole('radio', { name: 'Save it now' }).check(); const amount = page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount'); await amount.fill('5.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹5.50'); await amount.fill('10.50'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00'); await expect(page.getByRole('radio', { name: 'Save it now' })).toBeChecked(); await expect(submit(page)).toHaveText('Validate');
  await submit(page).click(); await expect(hold(page), 'refused: hold again').toBeChecked(); N('refused save reads', await page.getByRole('alert').allInnerTexts()); expect(pageProblems.splice(0).filter((p) => !p.startsWith('HTTP 422: POST'))).toEqual([]);
  // The rate put right: no choice, no hold left behind.
  await btn(page, 'Back to the items').click(); await rate.fill('100.00'); await expect(page.locator('.bill-total')).toContainText('105.00'); await btn(page, 'Go to payment').click(); await amount.fill('105.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00'); await page.waitForTimeout(1000); N('put right', { choice: await hold(page).count(), button: await submit(page).innerText() });
  // New invoice, a customer with no credit: held while unpaid, an ordinary save once paid.
  await page.goto('/sales/invoices/new-items'); page.on('dialog', (d) => void d.accept()); const who = page.getByRole('combobox', { name: 'Customer', exact: true }); await who.fill(`Full buyer ${s.u}`); await page.getByRole('option', { name: `Full buyer ${s.u}`, exact: true }).click(); await page.getByLabel('Goods leave from').selectOption({ label: PLACE }); await search(page).fill(BARCODE); await search(page).press('Enter');
  await expect(fact(page, 'Total')).toHaveText('₹105.00'); await expect(hold(page)).toBeChecked(); await expect(submit(page)).toHaveText('Hold for approval');
  // Paid and saved at once, before the figures come back.
  await btn(page, 'Add cash').click(); const label = await submit(page).innerText(); await submit(page).click(); await page.waitForTimeout(3500); N('New invoice, paid and pressed at once', { label, url: page.url().replace(/[0-9a-f-]{36}/, ':id').replace(baseUrl, ''), said: await main(page).getByRole('alert').allInnerTexts(), notice: await main(page).locator('.admin-notice').allInnerTexts(), problems: pageProblems.splice(0) });
  if (page.url().endsWith('/new-items')) { N('then', { choice: await hold(page).count(), button: await submit(page).allInnerTexts() }); if (await page.locator('.bill-line').count() === 1) { await expect(submit(page)).toHaveText('Save the invoice'); await submit(page).click(); await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/); } }
});

test('the address hint on order, booking and invoice, by the server’s rule', async ({ page, baseURL, pageProblems }) => {
  const hint = main(page).locator('.admin-notice').filter({ hasText: 'Invoicing this will need' }), see = async (path: string) => { await page.goto(path); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await expect(main(page).getByText('₹').first()).toBeVisible(); await page.waitForTimeout(1500); };
  await be(page, r); const over = await draft(bare, '49000.00'), under = await draft(bare, '40000.00'), at = await draft(bare, '50000.00');
  await see(`/sales/orders/${over}`); await expect(hint).toHaveText('Invoicing this will need the customer’s address, city, PIN code. Add it on the customer’s page'); await expect(hint.getByRole('link')).toHaveAttribute('href', `/admin/parties/${bare}`); await narrow(page);
  await see(`/sales/orders/${under}`); await expect(hint).toHaveCount(0); for (const who of [full, gst]) { await see(`/sales/orders/${await draft(who, '60000.00')}`); await expect(hint).toHaveCount(0); }
  // Someone who can't edit customers is told to ask; an address they may not see is there all the same; one who can't read customers is asked nothing.
  const reader = ['session:read', 'sales:read', 'items:read', 'parties:read']; await seedRole('hint_reader', 'E2E hint reader', reader); await seedRole('hint_none', 'E2E no customers', reader.filter((k) => k !== 'parties:read')); const big = await draft(full, '60000.00');
  const person = async (role: string) => apiSignIn(baseURL!, (await seedPerson(role)).email); await be(page, await person('hint_reader')); await see(`/sales/orders/${over}`); await expect(hint).toContainText('Ask someone who can edit customers to add it.'); await expect(hint.getByRole('link')).toHaveCount(0); await see(`/sales/orders/${big}`); await expect(hint).toHaveCount(0);
  const asked: string[] = []; page.on('request', (q) => { if (/\/api\/(parties|sales\/b2c-limit)/.test(q.url())) asked.push(q.url()); }); await be(page, await person('hint_none')); await see(`/sales/orders/${over}`); await expect(hint).toHaveCount(0); N('without customers, asked', asked); expect(pageProblems.splice(0)).toEqual([]);
  // A booking, and the same order judged on the value before GST.
  await be(page, r); const order = await draft(bare, '60000.00', scooter); await confirm(order); const so = await get<{ lines: { id: string }[] }>('/sales/orders', order); const cash = (await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items.find((m) => m.cash)!.id;
  const booking = (await call<{ id: string }>(r, 'post', '/sales/bookings', { orderLineId: so.lines[0]!.id, serialNo: serials[0], advance: { amount: '1000.00', accountId: cash, businessDate: today } })).id; await see(`/sales/bookings/${booking}`); await expect(hint).toContainText('address, city, PIN code'); await expect(hint.getByRole('link')).toHaveAttribute('href', `/admin/parties/${bare}`); await narrow(page); await see(`/sales/orders/${order}`); await expect(hint).toHaveCount(1);
  await setting('sales.b2c_details_basis', 'taxable_value');
  try { await see(`/sales/orders/${over}`); await expect(hint, '49,000 before GST').toHaveCount(0); await see(`/sales/orders/${at}`); await expect(hint, 'exactly the limit').toHaveCount(1); await see(`/sales/bookings/${booking}`); N('booking of 60,000 before GST, judged before GST: hints', await hint.count()); } finally { await setting('sales.b2c_details_basis', 'invoice_value'); }
  // The invoice's own refusal leads to the same page, and the address put in ends it all.
  const dn = (await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order, locationId: placeId, businessDate: today, notes: null, lines: [{ orderLineId: so.lines[0]!.id, qty: '1', batches: [{ batchId: rideBatch, qty: '1' }], serials: [serials[0]] }] })).id; await call(r, 'post', `/sales/deliveries/${dn}/post`, { id: dn });
  const out = (await get<{ lines: { id: string }[] }>('/sales/deliveries', dn)).lines[0]!.id; await see(`/sales/orders/${order}`); N('delivered, not invoiced: hints on the order', await hint.count()); const inv = (await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: bare, businessDate: today, notes: null, shipTo: null, lines: [{ deliveryLineId: out, qty: '1' }] })).id;
  await see(`/sales/invoices/${inv}`); N('draft invoice says beforehand', await hint.count()); await btn(page, 'Confirm').click(); const box = page.getByRole('dialog', { name: 'Confirm this invoice?' }); await box.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(box).toContainText('add the customer’s address, city, PIN code'); await expect(box.getByRole('link', { name: /^Open the customer/ })).toHaveAttribute('href', `/admin/parties/${bare}`); expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST /)]);
  await box.getByRole('link', { name: /^Open the customer/ }).click(); await expect(page).toHaveURL(new RegExp(`/admin/parties/${bare}$`)); await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Bare buyer');
});

test('Register payment from a customer’s statement, only for who may', async ({ page, baseURL }) => {
  await be(page, r); const path = `/accounts/collect/${s.dealerId}`, pay = btn(page, 'Register payment'), box = page.getByRole('dialog', { name: 'Register payment' }); await page.goto(path); await expect(fact(page, 'Owes')).toHaveText('₹3,150.00'); await narrow(page); await pay.click();
  const oldest = box.getByLabel(new RegExp(`^Pay ${s.overdue.number}`)), other = box.getByLabel(new RegExp(`^Pay ${s.open.number}`)); await expect(oldest).toHaveValue('1050.00'); await expect(other).toHaveValue(''); await expect(box).toContainText('Receipt: ₹1,050.00'); N('statement dialog reads', (await box.innerText()).replaceAll('\n', ' | ').slice(0, 600));
  await other.fill('100.00'); await expect(box).toContainText('Receipt: ₹1,150.00'); await narrow(page); await box.getByLabel('Money account').selectOption({ label: 'Cash' }); await box.getByRole('button', { name: 'Register payment' }).click(); await expect(box).toHaveCount(0); await expect(page.getByText(/^Receipt \S+ recorded/).first()).toBeAttached();
  await expect(fact(page, 'Owes')).toHaveText('₹2,000.00'); N('after paying the cursor is on', await focused(page)); await pay.click(); await expect(box.getByLabel(new RegExp(`^Pay ${s.open.number}`))).toHaveValue('2000.00'); await expect(box.getByLabel(/^Pay /)).toHaveCount(1); await page.keyboard.press('Escape');
  await page.goto(`/accounts/collect/${bare}`); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForTimeout(1500); await expect(pay, 'nothing owed').toHaveCount(0);
  const base = ['session:read', 'receivables:read', 'parties:read', 'payments:read', 'payments:write', 'money_accounts:read'];
  for (const [role, without, n] of [['st_all', '', 1], ['st_nowrite', 'payments:write', 0], ['st_noacct', 'money_accounts:read', 0]] as const) { await seedRole(role, `E2E ${role}`, base.filter((k) => k !== without)); await be(page, await apiSignIn(baseURL!, (await seedPerson(role)).email)); await page.goto(path); await expect(fact(page, 'Owes')).toHaveText('₹2,000.00'); await page.waitForTimeout(1200); await expect(pay, role).toHaveCount(n); }
});

test('a picture that is missing shows the plain tile, and the others keep theirs', async ({ page, pageProblems }) => {
  await be(page, till); const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.route('**/good-e2e.png', (x) => x.fulfill({ contentType: 'image/png', body: png })); await page.route('**/gone-e2e.png', (x) => x.fulfill({ status: 404, body: '' }));
  await page.route('**/api/items?**', async (x) => { const res = await x.fetch(), body = await res.json() as { items: { id: string; pictures: unknown[] }[] }; for (const i of body.items ?? []) { if (i.id === bell) i.pictures = [{ fileId: crypto.randomUUID(), url: `${baseUrl}/gone-e2e.png` }]; if (i.id === scooter) i.pictures = [{ fileId: crypto.randomUUID(), url: `${baseUrl}/good-e2e.png` }]; } await x.fulfill({ response: res, json: body }); });
  page.on('dialog', (d) => void d.accept());
  for (const path of ['/sales/quick-bill', '/sales/invoices/new-items']) {
    await page.goto(path); await search(page).fill(`Kappa ${s.u}`); await expect(page.locator('.quick-tile')).toHaveCount(2); const gone = page.locator('.quick-tile').filter({ hasText: BELL }), good = page.locator('.quick-tile').filter({ hasText: SCOOTER });
    await expect(gone.locator('.quick-thumb')).toHaveText('KB'); await expect(gone.locator('img')).toHaveCount(0); await expect(good.locator('img')).toHaveCount(1); const [a, b] = [await gone.boundingBox(), await good.boundingBox()]; N(`${path} tiles`, [a!.width, a!.height, b!.width, b!.height]); await gone.click(); await expect(page.getByRole('group', { name: BELL })).toBeVisible();
  }
  const left = pageProblems.splice(0); N('problems', left); expect(left.filter((p) => !/gone-e2e|404/.test(p))).toEqual([]);
});

test('the Agent box says no commission when the bill has no scooter', async ({ page }) => {
  await call(o, 'put', `/agents/${s.supplierId}`, { partyId: s.supplierId, basis: 'fixed', figure: '100.00', active: true, version: null }); await be(page, till); const none = page.getByText('No commission: this bill has no scooter.'), agent = page.getByLabel('Agent', { exact: true }), NAME = `Odoo supplier ${s.u}`;
  await page.goto('/sales/quick-bill'); await page.getByLabel('Goods leave from').selectOption({ label: PLACE }); await search(page).fill(BARCODE); await search(page).press('Enter'); await expect(fact(page, 'Total')).toHaveText('₹105.00'); await btn(page, 'Go to payment').click(); await expect(agent).toBeVisible(); await page.waitForTimeout(800); await expect(none, 'no agent, nothing said').toHaveCount(0);
  await agent.selectOption({ label: NAME }); await expect(none).toBeVisible(); N('the box is described by', await agent.evaluate((el) => (el.getAttribute('aria-describedby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent))); await narrow(page); await agent.selectOption({ label: 'No agent' }); await expect(none).toHaveCount(0); await agent.selectOption({ label: NAME });
  await btn(page, 'Back to the items').click(); await search(page).fill(`KS-${s.u}`); await search(page).press('Enter'); const ride = page.getByRole('group', { name: SCOOTER }); await ride.getByRole('checkbox').last().check(); await btn(page, 'Go to payment').click(); await expect(agent.locator('option:checked')).toHaveText(NAME); await page.waitForTimeout(1000); await expect(none, 'a scooter earns it').toHaveCount(0);
  page.on('dialog', (d) => void d.accept()); await page.goto('/sales/invoices/new-items'); await agent.selectOption({ label: NAME }); await page.waitForTimeout(800); await expect(none, 'nothing on the bill yet').toHaveCount(0); await search(page).fill(BARCODE); await search(page).press('Enter'); await expect(none).toBeVisible();
  await search(page).fill(`KS-${s.u}`); await search(page).press('Enter'); await expect(page.getByRole('group', { name: SCOOTER })).toBeVisible(); await expect(none).toHaveCount(0); await expectAccessible(page);
});
