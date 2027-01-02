// Test round only, never merged (RAD-278, #1334 with #1333): booking a unit from its order, the booking's page, test rides to come and past, "no credit" said as that, and selects that keep their value when their choices come late. Made-up data.
import { randomInt, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, seedSales, today } from './o1334help.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';
import { receiveStock } from './seed-stock.ts';
test.use({ actionTimeout: 20_000 }); test.describe.configure({ mode: 'default', timeout: 300_000 });
const N = (what: string, v: unknown) => console.log(`V1334 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const NONE = 'This customer has no credit, and this sale would leave them owing', OVER = 'This takes the customer over their credit limit';
const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const money = (x: string) => `₹${Number(x).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
const day = `${today.slice(8)}-${today.slice(5, 7)}-${today.slice(0, 4)}`;
const phone = () => `9${String(randomInt(100_000_000, 999_999_999))}`;
const get = <T,>(api: APIRequestContext, path: string, id: string) => call<T>(api, 'get', `${path}/${id}?input=${enc({ id })}`);
const be = async (page: Page, api: APIRequestContext) => { await page.context().clearCookies(); await page.context().addCookies((await api.storageState()).cookies); };
/** Every read answers late, each by its own time, so choices arrive after the values they are for. */
const slow = (page: Page) => page.route('**/api/**', async (route) => { if (route.request().method() === 'GET') await new Promise((d) => setTimeout(d, randomInt(200, 1800))); await route.continue(); });
type Order = { number: string; total?: string; amounts: { total: string }; lines: { id: string; itemId: string }[] };
let s: Awaited<ReturnType<typeof seedSales>>, r: APIRequestContext, o: APIRequestContext, MODEL = '', CODE = '', vehicle = '', plain = '', serials: string[] = [], STORE2 = '', DEMO = '', cash = '';
let BUYER = '', buyerLead = '', namedLead = '', NAMED = '', unnamedLead = '', order = '', vehicleLine = '', limited = '', LIMITED = '', booking = '';
const line = (itemId: string, rate: string, qty = '1') => ({ itemId, qty, rate, discountPercent: '0' });
const newOrder = async (partyId: string, lines: object[]) => (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines })).id;
/** Confirms an order, by the owner's approval where a check asks for one. */
async function confirm(id: string) {
  const press = () => r.post(`/api/sales/orders/${id}/confirm`, { data: { id }, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT']}` } });
  if ((await press()).ok()) return;
  await call(r, 'post', `/sales/orders/${id}/override`, { id });
  const ask = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/sales-order-override?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === id)!.id;
  const { versionHash } = await get<{ versionHash: string }>(o, '/approvals/sales-order-override', ask);
  await call(o, 'post', `/approvals/sales-order-override/${ask}/decision`, { id: ask, decision: 'approve', versionHash });
  const again = await press(); expect(again.ok(), await again.text()).toBe(true);
}
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000); s = await seedSales(browser, baseURL!); const person = async (role: string) => apiSignIn(baseURL!, (await seedPerson(role)).email); r = await person('admin'); o = await person('owner'); const { u } = s;
  MODEL = `Book scooter ${u}`; CODE = `89${String(randomInt(10_000_000, 99_999_999))}`; STORE2 = `Book second store ${u}`; DEMO = `Book demo bay ${u}`; BUYER = `Book buyer ${u}`; NAMED = `Ride lead ${u}`; LIMITED = `Book limited ${u}`;
  await call(r, 'put', '/gst/rates', { hsn: '8711', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `Zz vehicles ${u}` });
  vehicle = (await call<{ id: string }>(r, 'post', '/items', { sku: `BK-${u}`, name: MODEL, categoryId, hsn: '8711', unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '20000' })).id;
  plain = (await call<{ id: string }>(r, 'post', '/items', { sku: `BP-${u}`, name: `Book part ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: CODE, serialised: false, hasChassis: false, purchasePrice: '500' })).id;
  const place = async (code: string, name: string, kind: string) => (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `${code}-${u}`, name, kind })).id;
  const second = await place('BS', STORE2, 'store'), demo = await place('BD', DEMO, 'demo'); const chassis = [1, 2, 3, 4].map((n) => `MB3${u}${n}`); serials = chassis.map((c) => `S${c}`);
  const unit = (c: string) => ({ serialNo: `S${c}`, chassisNo: c });
  const batches = await receiveStock([{ itemId: vehicle, qty: '3', rate: '20000', units: [unit(chassis[0]!), unit(chassis[1]!), unit(chassis[3]!)] }, { itemId: plain, qty: '10', rate: '500' }], s.locationId, today);
  await receiveStock([{ itemId: vehicle, qty: '1', rate: '20000', units: [unit(chassis[2]!)] }], second, today);
  await call(r, 'post', '/stock/transfers', { fromId: s.locationId, toId: demo, businessDate: today, reason: 'E2E: demo unit', lines: [{ itemId: vehicle, qty: '1', batches: [{ batchId: batches[vehicle]!, qty: '1' }], serials: [serials[3]!] }] });
  cash = (await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items.find((m) => m.cash)!.id;
  const lead = async (name?: string) => (await call<{ id: string }>(r, 'post', '/leads', { phone: phone(), source: 'manual', ...(name === undefined ? {} : { name }) })).id;
  buyerLead = await lead(BUYER); namedLead = await lead(NAMED); unnamedLead = await lead();
  const { quoteId } = await call<{ quoteId: string }>(r, 'post', `/sales/leads/${buyerLead}/quote`, { id: buyerLead, stateCode: '27', businessDate: today, validUntil: null, notes: null, lines: [line(vehicle, '30000.00'), line(plain, '1000.00', '2')] });
  await call(r, 'post', `/sales/quotes/${quoteId}/send`, { id: quoteId }); order = (await call<{ orderId: string }>(r, 'post', `/sales/quotes/${quoteId}/accept`, { id: quoteId, businessDate: today })).orderId;
  limited = (await call<{ id: string }>(r, 'post', '/parties', { name: LIMITED, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  await call(r, 'put', `/parties/${limited}/credit`, { id: limited, creditDays: 5, creditLimit: '100.00', reason: 'E2E: terms' });
  const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const ride = async (leadId: string, days: number, note: string) => (await call<{ id: string }>(r, 'post', '/sales/test-rides', { leadId, itemId: vehicle, serialNo: serials[3]!, scheduledAt: at(days), note: `${note} ${u}` })).id;
  await ride(namedLead, 3, 'later'); await ride(unnamedLead, 1, 'sooner'); await ride(namedLead, -4, 'older'); await ride(unnamedLead, -2, 'overdue');
  const done = await ride(namedLead, -1, 'newest'); await call(r, 'post', `/sales/test-rides/${done}/outcome`, { id: done, outcome: 'liked' });
});
test('booking from the order: filled in, units with places, saved as shown', async ({ page }) => {
  await be(page, r); const book = main(page).getByRole('link', { name: 'Book a unit', exact: true });
  await page.goto(`/sales/orders/${order}`); await expect(main(page).getByText(BUYER).first()).toBeVisible(); await page.waitForTimeout(1500); await expect(book, 'a draft order').toHaveCount(0);
  await confirm(order); const so = await get<Order>(r, '/sales/orders', order); vehicleLine = so.lines.find((l) => l.itemId === vehicle)!.id;
  await page.goto(`/sales/orders/${order}`); await expect(book).toBeVisible(); await narrow(page);
  await slow(page); await book.click(); await expect(page).toHaveURL(new RegExp(`/sales/bookings/new\\?orderId=${order}$`));
  await expect(page.getByRole('combobox', { name: 'Order', exact: true })).toHaveValue(new RegExp(BUYER));
  await expect(page.getByLabel('Order line', { exact: true })).toHaveValue(vehicleLine);
  const enquiry = page.getByLabel('Enquiry (optional)'); await expect(enquiry).toHaveValue(buyerLead); await expect(enquiry.locator('option:checked')).toContainText(BUYER); await page.waitForTimeout(4000);
  expect([await enquiry.inputValue(), await page.getByLabel('Order line', { exact: true }).inputValue()], 'still so once everything has answered').toEqual([buyerLead, vehicleLine]);
  N('enquiry choices', (await enquiry.locator('option').allInnerTexts()).filter((x) => x.includes(s.u) || x.startsWith('No')));
  const item = (n: number) => main(page).getByRole('listitem').filter({ has: page.getByRole('button', { name: `Use ${serials[n]!}`, exact: true }) });
  await expect(item(0)).toContainText(`at Odoo store ${s.u}`); await expect(item(1)).toContainText(`at Odoo store ${s.u}`); await expect(item(2)).toContainText(`at ${STORE2}`); await expect(item(3), 'the demo unit is not offered').toHaveCount(0);
  N('a unit offered reads', await item(2).innerText()); await page.unroute('**/api/**'); await narrow(page); await expectAccessible(page);
  await page.getByRole('button', { name: `Use ${serials[2]!}`, exact: true }).click(); await expect(page.getByLabel('Serial number', { exact: false }).first()).toHaveValue(serials[2]!);
  await page.getByLabel('Amount', { exact: true }).fill('5000.50'); await page.getByLabel('Paid into').selectOption(cash); await btn(page, 'Save the booking').click();
  await expect(page).toHaveURL(/\/sales\/bookings\/[0-9a-f-]{36}$/); booking = new URL(page.url()).pathname.split('/').pop()!;
  const b = await get<{ leadId: string | null; orderId: string; serialNo: string; orderLineId?: string }>(r, '/sales/bookings', booking); expect([b.leadId, b.orderId, b.serialNo]).toEqual([buyerLead, order, serials[2]]);
  await page.goto(`/sales/orders/${order}`); await expect(main(page).getByText(BUYER).first()).toBeVisible(); await page.waitForTimeout(1500); await expect(book, 'nothing left to book').toHaveCount(0);
  await page.goto('/sales/bookings/new'); const box = page.getByRole('combobox', { name: 'Order', exact: true }); await box.fill(BUYER); await page.waitForTimeout(2000); N('a booked order is offered', await page.getByRole('option').allInnerTexts()); await expect(page.getByRole('option', { name: new RegExp(BUYER) })).toHaveCount(0);
});
test('a booking begun without an order: the order is searched, its line and units follow', async ({ page }) => {
  const mine = await newOrder(s.otherId, [line(vehicle, '30000.00')]), parts = await newOrder(s.otherId, [line(plain, '1000.00')]); await confirm(mine); await confirm(parts); const no = (await get<Order>(r, '/sales/orders', mine)).number, partsNo = (await get<Order>(r, '/sales/orders', parts)).number;
  await be(page, r); await page.goto(`/sales/orders/${parts}`); await expect(main(page).getByText(s.OTHER).first()).toBeVisible(); await page.waitForTimeout(1500); await expect(main(page).getByRole('link', { name: 'Book a unit', exact: true }), 'an order with no vehicle').toHaveCount(0);
  await page.goto('/sales/bookings/new'); await btn(page, 'Save the booking').click(); await expect(main(page).getByText('Choose an order').first()).toBeVisible();
  const box = page.getByRole('combobox', { name: 'Order', exact: true }); await box.fill(s.OTHER); await expect(page.getByRole('option', { name: new RegExp(no.replaceAll('/', '\\/')) })).toBeVisible(); await expect(page.getByRole('option', { name: new RegExp(partsNo.replaceAll('/', '\\/')) })).toHaveCount(0);
  await page.getByRole('option', { name: new RegExp(no.replaceAll('/', '\\/')) }).click(); await expect(page.getByLabel('Order line', { exact: true })).not.toHaveValue(''); await expect(page.getByLabel('Enquiry (optional)')).toHaveValue('');
  await expect(page.getByRole('button', { name: `Use ${serials[0]!}`, exact: true })).toBeVisible(); if (booking !== '') await expect(page.getByRole('button', { name: `Use ${serials[2]!}`, exact: true }), 'the unit already booked').toHaveCount(0);
});
test('the booking page: what it links to, and its amounts', async ({ page, baseURL, pageProblems }) => {
  expect(booking, 'made by the first test').not.toBe(''); await be(page, r); await page.goto(`/sales/bookings/${booking}`); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Booking \S+/);
  const so = await get<Order>(r, '/sales/orders', order), total = so.amounts?.total ?? so.total!; N('order total', total);
  await expect(fact(page, 'Order total')).toHaveText(money(total)); await expect(fact(page, 'Advance taken')).toHaveText('₹5,000.50'); await expect(fact(page, 'Advance left')).toHaveText('₹5,000.50'); await expect(fact(page, 'Order total less this advance')).toHaveText(money((Number(total) - 5000.5).toFixed(2)));
  await expectAccessible(page); await narrow(page);
  for (const [href, says] of [[`/sales/orders/${order}`, so.number], ['/accounts/payments/', ''], ['/stock/units/', serials[2]!]] as const) {
    await page.goto(`/sales/bookings/${booking}`); const a = main(page).locator(`a[href^="${href}"]`).first(); await expect(a).toBeVisible(); N(`link to ${href.split('/').slice(1, 3).join(' ')}`, await a.innerText()); await a.click(); await expect(page).toHaveURL(new RegExp(href)); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); if (says !== '') await expect(main(page).getByText(says).first()).toBeVisible();
  }
  const letters = s.u.toLowerCase().replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!); await seedRole(`bookonly_${letters}`, 'E2E sees bookings only', ['session:read', 'bookings:read']); const only = await apiSignIn(baseURL!, (await seedPerson(`bookonly_${letters}`)).email);
  const raw = await get<{ order: { number: string | null; total: string | null } }>(only, '/sales/bookings', booking); expect(raw.order).toEqual({ number: null, total: null });
  expect(pageProblems.splice(0), 'nothing refused to the admin').toEqual([]); await be(page, only); await page.goto(`/sales/bookings/${booking}`); await expect(fact(page, 'Advance taken')).toBeVisible(); await expect(fact(page, 'Order total')).toHaveCount(0); await expect(main(page).locator('a[href^="/sales/orders/"], a[href^="/accounts/payments/"], a[href^="/stock/units/"]')).toHaveCount(0);
  await page.goto('/sales/test-rides'); const hid = main(page).getByRole('row').filter({ hasText: `later ${s.u}` }); await expect(hid).toContainText('A lead you can’t open'); await expect(hid).not.toContainText(NAMED);
  // Without money_accounts:read the page asks for the accounts and is refused, as on dev: that read and no other.
  expect(pageProblems.splice(0).filter((p) => !/^HTTP 403: GET .*\/api\/money-accounts(\?|$)/.test(p))).toEqual([]);
});
test('test rides: to come soonest first, past newest first, overdue and unnamed said', async ({ page }) => {
  await be(page, r); await page.goto('/sales/test-rides'); const table = (name: string) => main(page).getByRole('table', { name: new RegExp(name) });
  const notes = async (name: string) => (await table(name).getByRole('row').filter({ hasText: s.u }).allInnerTexts()).map((x) => /(later|sooner|older|overdue|newest) /.exec(x.replaceAll('\n', ' '))?.[1]);
  await expect(table('Upcoming rides').getByRole('row').filter({ hasText: s.u })).toHaveCount(2); await expect(table('Past rides').getByRole('row').filter({ hasText: s.u })).toHaveCount(3);
  expect(await notes('Upcoming rides')).toEqual(['sooner', 'later']); expect(await notes('Past rides')).toEqual(['newest', 'overdue', 'older']);
  const row = (note: string) => main(page).getByRole('row').filter({ hasText: `${note} ${s.u}` });
  await expect(row('sooner')).toContainText(`Unnamed lead of ${day}`); await expect(row('sooner')).toContainText('Not recorded yet'); await expect(row('later')).toContainText(NAMED);
  await expect(row('overdue')).toContainText('Overdue: not recorded'); await expect(row('overdue')).toContainText(`Unnamed lead of ${day}`); await expect(row('newest')).toContainText('Liked it');
  expect(await main(page).getByText('Test rides', { exact: true }).and(page.locator(':not(nav *)')).count(), 'the title once, beside the trail at the top').toBe(1); N('Group by choices', await main(page).getByLabel(/^Group by/).evaluateAll((l) => l.map((x) => [...x.querySelectorAll('option')].map((y) => y.textContent)))); N('headings', await main(page).getByRole('heading').allInnerTexts());
  await expectAccessible(page); await narrow(page);
  await row('overdue').getByRole('button', { name: /^Record how it went/ }).click(); await page.getByRole('dialog').getByLabel('Outcome').selectOption({ label: 'Didn’t turn up' }); await page.getByRole('dialog').getByRole('button', { name: 'Record it' }).click(); await expect(row('overdue')).toContainText('Didn’t turn up'); await expect(row('overdue')).not.toContainText('Overdue');
});
test('scheduling a ride: unnamed leads told apart, the model’s demo units with their place', async ({ page }) => {
  await be(page, r); await page.goto('/sales/test-rides/new'); const lead = page.getByLabel('Lead', { exact: true }); await expect(lead.locator(`option[value="${unnamedLead}"]`)).toHaveText(new RegExp(`^Unnamed lead of ${day}, .*\\d`)); N('an unnamed lead reads', await lead.locator(`option[value="${unnamedLead}"]`).innerText());
  await lead.selectOption(unnamedLead); await page.getByRole('combobox', { name: 'Vehicle model' }).fill(MODEL); await page.getByRole('option', { name: MODEL }).first().click();
  const units = main(page).getByRole('listitem').filter({ has: page.getByRole('button', { name: /^Use / }) }); await expect(units).toHaveCount(1); await expect(units).toContainText(`at ${DEMO}`); await expectAccessible(page); await narrow(page);
  await page.getByRole('button', { name: `Use ${serials[3]!}`, exact: true }).click(); await page.getByLabel('When', { exact: true }).fill(new Date(Date.now() + 5 * 86_400_000 + 330 * 60_000).toISOString().slice(0, 16)); await page.getByLabel('Note (optional)').fill(`typed ${s.u}`);
  await btn(page, 'Schedule the ride').click(); await expect(page).toHaveURL(/\/sales\/test-rides$/); await expect(main(page).getByRole('table', { name: /Upcoming rides/ }).getByRole('row').filter({ hasText: `typed ${s.u}` })).toContainText(`Unnamed lead of ${day}`);
});
test('no credit is said as that: confirming an order, its review, and the bill’s preview; a limit is still a limit', async ({ page, pageProblems }) => {
  for (const [who, partyId, name, says, not] of [['no credit', s.otherId, s.OTHER, NONE, OVER], ['a limit', limited, LIMITED, OVER, NONE]] as const) {
    await be(page, r); const id = await newOrder(partyId, [line(plain, '1000.00')]); await page.goto(`/sales/orders/${id}`); await btn(page, 'Confirm').click(); await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    const box = page.getByRole('dialog'); await expect(box.getByRole('alert').first()).toBeVisible(); const words = await box.innerText(); N(`${who}: order`, words.replaceAll('\n', ' | ')); if (who === 'no credit') expect.soft(words, `${who}: order`).toContain(says); expect.soft(words, `${who}: order`).not.toContain(not);
    expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/confirm$/)]); await box.getByRole('button', { name: 'Ask for an override' }).click(); await expect(box).toHaveCount(0);
    await be(page, o); await page.goto('/sales/approvals'); const row = main(page).getByRole('row').filter({ has: page.locator(`a[href="/sales/orders/${id}"]`) }); await expect(row).toBeVisible(); N(`${who}: approvals row`, (await row.innerText()).replaceAll('\n', ' | ')); await row.getByRole('button', { name: /^Review the order/ }).click(); await expect(main(page).getByText(says).or(page.getByRole('dialog').getByText(says)).first()).toBeVisible(); await expect(page.getByText(not)).toHaveCount(0); await narrow(page);
    await page.goto('/approvals'); const all = main(page).getByRole('row').filter({ hasText: name }).first(); if (await all.waitFor({ timeout: 8000 }).then(() => true, () => false)) N(`${who}: all approvals row`, (await all.innerText()).replaceAll('\n', ' | '));
    await be(page, r); await page.goto('/sales/quick-bill'); await page.getByLabel('Goods leave from').selectOption({ label: `Odoo store ${s.u}` }); const search = page.getByRole('searchbox', { name: 'Search or scan' }); await search.fill(CODE); await search.press('Enter'); const part = page.getByRole('group', { name: `Book part ${s.u}` }); await expect(part).toBeVisible(); await page.waitForTimeout(1500); await part.getByLabel('Rate before GST').fill('1000.00');
    const customer = page.getByRole('combobox', { name: 'Named customer' }); await customer.fill(name); await page.getByRole('option', { name: new RegExp(name) }).first().click(); await expect(main(page).getByText(says).first(), `${who}: preview`).toBeVisible(); await expect(main(page).getByText(not)).toHaveCount(0);
  }
});
test('selects elsewhere keep their value when their choices come late', async ({ page }) => {
  await be(page, r); const truth = await get<{ categoryId: string; unit: string }>(r, '/items', vehicle);
  const so = await newOrder(s.dealerId, [line(s.itemId, '1000.00')]); await confirm(so); const ordered = await get<Order>(r, '/sales/orders', so); const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: so, locationId: s.locationId, businessDate: today, notes: null, lines: [{ orderLineId: ordered.lines[0]!.id, qty: '1', batches: [{ batchId: s.batchId, qty: '1' }], serials: [] }] });
  await slow(page);
  for (let n = 0; n < 3; n++) {
    await page.goto(`/admin/items/${vehicle}`); await main(page).getByRole('button', { name: /^Edit/ }).first().click(); const box = page.getByRole('dialog'), category = box.getByLabel('Category');
    await expect(category).toHaveValue(truth.categoryId); await page.waitForTimeout(3000); expect(await category.inputValue(), `item category, visit ${n + 1}`).toBe(truth.categoryId); N('item selects', await box.locator('select').evaluateAll((l) => l.map((x) => (x as HTMLSelectElement).selectedOptions[0]?.textContent)));
    await page.goto(`/sales/deliveries/${dn.id}/edit`); const place = page.getByLabel('Deliver from'); await expect(place).toHaveValue(s.locationId); await page.waitForTimeout(3000); expect(await place.inputValue(), `delivery place, visit ${n + 1}`).toBe(s.locationId);
  }
  // A choice made by hand is not put back to the old one.
  await page.goto('/sales/test-rides/new'); const lead = page.getByLabel('Lead', { exact: true }); await expect(lead.locator(`option[value="${namedLead}"]`)).toHaveCount(1); await lead.selectOption(namedLead); await page.getByLabel('Note (optional)').fill('made-up words'); await lead.selectOption(unnamedLead); await page.getByLabel('Note (optional)').fill('more made-up words'); await page.waitForTimeout(3000); await expect(lead).toHaveValue(unnamedLead);
});
