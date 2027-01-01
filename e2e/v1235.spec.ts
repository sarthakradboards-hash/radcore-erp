// Test round only, never merged (RAD-278 D-058, #1235): "Delivered on" for a couriered delivery, and Dispatched on the order list until then. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, seedSales, sql, theme, today } from './o3.local.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ actionTimeout: 20_000, expectedStatuses: [403, 409, 422] });
test.describe.configure({ mode: 'default', timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`O1235 ${what} => ${JSON.stringify(v)}`);
const ago = (n: number) => indiaDate(new Date(Date.now() - n * 86_400_000)), u = randomUUID().slice(0, 5).toUpperCase(), SENT = ago(4);
type Order = { id: string; number: string; line: string };
let s: Awaited<ReturnType<typeof seedSales>>, owner: APIRequestContext, sales: APIRequestContext, reader: APIRequestContext, party = '';
const be = async (page: Page, api: APIRequestContext) => { await page.context().clearCookies(); await page.context().addCookies((await api.storageState()).cookies); };
const order = async (qty: string): Promise<Order> => {
  const { id } = await call<{ id: string }>(owner, 'post', '/sales/orders', { partyId: party, businessDate: SENT, notes: null, lines: [{ itemId: s.itemId, qty, rate: '1000.00', discountPercent: '0' }] });
  await call(owner, 'post', `/sales/orders/${id}/confirm`, { id });
  const o = await call<{ number: string; lines: { id: string }[] }>(owner, 'get', `/sales/orders/${id}?input=${enc({ id })}`);
  return { id, number: o.number, line: o.lines[0]!.id };
};
const delivery = async (o: Order, qty: string, post = true) => {
  const { id } = await call<{ id: string }>(owner, 'post', '/sales/deliveries', { orderId: o.id, locationId: s.locationId, businessDate: SENT, notes: null, lines: [{ orderLineId: o.line, qty, batches: [{ batchId: s.batchId, qty }], serials: [] }] });
  if (post) await call(owner, 'post', `/sales/deliveries/${id}/post`, { id });
  return id;
};
const put = async (api: APIRequestContext, id: string, courier: object | null) => {
  const res = await api.put(`/api/sales/deliveries/${id}/courier`, { data: { id, courier }, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`, 'sec-fetch-site': 'same-origin' } });
  return res.status() === 200 ? 'ok' : (/"code":"([a-z_]+)"/.exec(await res.text())?.[1] ?? String(res.status()));
};
const saved = async (id: string) => (await call<{ courier: { name: string; trackingNumber: string | null; deliveredOn: string | null } | null }>(owner, 'get', `/sales/deliveries/${id}?input=${enc({ id })}`)).courier;
const box = (page: Page) => page.getByRole('dialog'), section = (page: Page) => main(page).getByRole('region', { name: 'Courier' });
const row = (page: Page, o: Order) => main(page).locator('tbody tr').filter({ has: page.getByRole('link', { name: o.number, exact: true }) });
/** The order's delivery badge as the list shows it. */
const badge = async (page: Page, o: Order, text: string) => { await page.goto('/sales/orders'); await expect(row(page, o)).toHaveCount(1); await expect(row(page, o).locator('.kit-badge').filter({ hasText: /^(Not delivered|Part delivered|Delivered|Part dispatched|Dispatched)$/ }), `${o.number} reads ${text}`).toHaveText(text); };

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); s = await seedSales(browser, baseURL!); owner = (await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! })).request;
  // A customer of its own: the seeded dealer has a bill past its credit days, so its next delivery rightly waits.
  party = (await call<{ id: string }>(owner, 'post', '/parties', { name: `Courier buyer ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  await call(owner, 'put', `/parties/${party}/credit`, { id: party, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' }); await call(owner, 'put', `/sales/party-price-lists/${party}`, { partyId: party, priceListId: s.listId, reason: 'E2E: price list' });
  await seedRole('dn_reader', 'Reads sales only', ['session:read', 'sales:read']); reader = await apiSignIn(baseURL!, (await seedPerson('dn_reader')).email); sales = await apiSignIn(baseURL!, (await seedPerson('sales')).email);
});

test('1235-1 the box: on a posted delivery only, from its own day to today; the order reads Dispatched until it is filled', async ({ page }) => {
  await be(page, owner); const o = await order('1'), id = await delivery(o, '1', false);
  await page.goto(`/sales/deliveries/${id}`); await btn(page, 'Add courier details').click(); await expect(box(page).getByRole('textbox').first()).toBeVisible(); await expect(box(page).getByLabel(/^Delivered on/)).toHaveCount(0); await page.keyboard.press('Escape');
  expect(await put(owner, id, { name: 'Blue Dart', trackingNumber: null, deliveredOn: today }), 'a draft has not arrived').toBe('wrong_status'); expect(await saved(id)).toBeNull(); expect(await put(owner, id, { name: 'Blue Dart', trackingNumber: `TRK${u}` })).toBe('ok'); await badge(page, o, 'Not delivered');
  await call(owner, 'post', `/sales/deliveries/${id}/post`, { id }); await badge(page, o, 'Dispatched');
  await page.goto(`/sales/deliveries/${id}`); await expect(section(page)).toContainText(`TRK${u}`); await expect(section(page)).not.toContainText('Delivered on'); await btn(page, 'Change courier details').click(); const day = box(page).getByLabel(/^Delivered on/); await expect(day).toHaveValue('');
  for (const [what, date] of [['before it left', ago(5)], ['tomorrow', ago(-1)]] as const) { await day.fill(date); await box(page).getByRole('button', { name: 'Save' }).click(); await expect(day, what).toHaveAttribute('aria-invalid', 'true'); say(what, (await box(page).innerText()).replace(/\s+/g, ' ')); await expect(box(page)).not.toContainText('before its quote'); expect((await saved(id))!.deliveredOn).toBeNull(); }
  await narrow(page); await day.fill(SENT); await box(page).getByRole('button', { name: 'Save' }).focus(); await page.keyboard.press('Enter'); await expect(box(page)).toHaveCount(0); await expect(section(page)).toContainText(`Delivered on ${formatDate(SENT)}`); say('the courier reads', (await section(page).innerText()).replace(/\s+/g, ' ')); expect(await saved(id)).toEqual({ name: 'Blue Dart', trackingNumber: `TRK${u}`, deliveredOn: SENT });
  await badge(page, o, 'Delivered'); await page.goto(`/sales/orders/${o.id}`); await expect(main(page)).toContainText(`Delivered on ${formatDate(SENT)}`);
  // Correcting the number alone keeps the date, on the screen and for a caller that leaves it out; emptying the box takes it off.
  await page.goto(`/sales/deliveries/${id}`); await btn(page, 'Change courier details').click(); await expect(day).toHaveValue(SENT); await box(page).getByLabel(/^Tracking/).fill(`NEW${u}`); await box(page).getByRole('button', { name: 'Save' }).click(); await expect(box(page)).toHaveCount(0); expect(await saved(id)).toMatchObject({ trackingNumber: `NEW${u}`, deliveredOn: SENT }); expect(await put(owner, id, { name: 'DTDC', trackingNumber: null })).toBe('ok'); expect(await saved(id)).toEqual({ name: 'DTDC', trackingNumber: null, deliveredOn: SENT });
  await page.reload(); await btn(page, 'Change courier details').click(); await day.fill(''); await box(page).getByRole('button', { name: 'Save' }).click(); await expect(box(page)).toHaveCount(0); expect((await saved(id))!.deliveredOn).toBeNull(); await badge(page, o, 'Dispatched');
  // Today is allowed; removing the courier takes the date with it, and a courier added again starts without one.
  expect(await put(owner, id, { name: 'DTDC', trackingNumber: null, deliveredOn: today })).toBe('ok'); await page.goto(`/sales/deliveries/${id}`); await btn(page, 'Remove courier details').click(); const sure = page.getByRole('dialog').or(page.getByRole('alertdialog')); await expect(sure).toContainText('delivered date'); await sure.getByRole('button', { name: 'Remove courier details' }).click(); await expect(sure).toHaveCount(0); expect(await saved(id)).toBeNull(); await badge(page, o, 'Delivered'); expect(await put(owner, id, { name: 'DTDC', trackingNumber: null })).toBe('ok'); expect((await saved(id))!.deliveredOn).toBeNull();
  // The change log keeps each date.
  const log = await sql(`select count(*)::int as n from radcore.audit_log where table_name = 'delivery_couriers' and to_jsonb(audit_log)::text like '%delivered_on%' and to_jsonb(audit_log)::text like $1`, [`%${id}%`]).catch((e: unknown) => [{ n: String(e) }]); say('change log rows with the date', log);
});

test('1235-2 part deliveries, the filter, and a delivery cancelled', async ({ page }) => {
  await be(page, owner); const o = await order('3'), plain = await order('1'), first = await delivery(o, '1'); await delivery(plain, '1');
  await badge(page, o, 'Part delivered'); await put(owner, first, { name: 'DTDC', trackingNumber: null }); await badge(page, o, 'Part dispatched'); await badge(page, plain, 'Delivered');
  // All of it has left, by hand but for the first: one parcel on its way keeps the order Dispatched.
  const second = await delivery(o, '2'); await badge(page, o, 'Dispatched'); await put(owner, second, { name: 'Trackon', trackingNumber: null, deliveredOn: today }); await badge(page, o, 'Dispatched');
  await page.goto('/sales/orders'); const pick = main(page).getByLabel('Delivery', { exact: true }); say('the filter offers', await pick.locator('option').allInnerTexts()); await pick.selectOption({ label: 'Delivered or dispatched' }); await expect(row(page, o)).toHaveCount(1); await expect(row(page, plain)).toHaveCount(1); await pick.selectOption({ label: 'Not delivered' }); await expect(row(page, o)).toHaveCount(0); await expect(row(page, plain)).toHaveCount(0); await pick.selectOption({ label: 'Part delivered or dispatched' }); await expect(row(page, o)).toHaveCount(0);
  await put(owner, first, { name: 'DTDC', trackingNumber: null, deliveredOn: today }); await badge(page, o, 'Delivered');
  // The parcel still out is cancelled: what's left was handed over, so nothing is on its way.
  await put(owner, first, { name: 'DTDC', trackingNumber: null, deliveredOn: null }); await badge(page, o, 'Dispatched'); await call(owner, 'post', `/sales/deliveries/${first}/cancel`, { id: first, businessDate: today, reason: 'E2E: never left' }); await badge(page, o, 'Part delivered'); expect(await put(owner, first, { name: 'DTDC', trackingNumber: null, deliveredOn: today }), 'a cancelled delivery').toBe('wrong_status'); await page.goto(`/sales/deliveries/${first}`); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await expect(btn(page, 'Change courier details')).toHaveCount(0);
  await page.goto('/sales/orders'); await expect(row(page, o)).toHaveCount(1); for (const to of ['light', 'dark'] as const) { await theme(page, to); await expectAccessible(page); } await theme(page, 'light'); for (const width of [1366, 1280, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), String(width)).toBeLessThanOrEqual(0); } await page.setViewportSize({ width: 1366, height: 800 });
});

test('1235-3 who may fill it', async ({ page }) => {
  const o = await order('1'), id = await delivery(o, '1'); await put(owner, id, { name: 'Blue Dart', trackingNumber: null, deliveredOn: today });
  expect(await put(reader, id, { name: 'Blue Dart', trackingNumber: null, deliveredOn: null }), 'reads only').toBe('forbidden'); expect((await saved(id))!.deliveredOn).toBe(today);
  await be(page, reader); await page.goto(`/sales/deliveries/${id}`); await expect(section(page)).toContainText(`Delivered on ${formatDate(today)}`); await expect(btn(page, 'Change courier details')).toHaveCount(0); await expect(btn(page, 'Remove courier details')).toHaveCount(0);
  const may = await sql(`select scope from radcore.role_grants where role = 'sales' and permission = 'deliveries:write'`); say('the sales role', { may, someoneElses: await put(sales, id, { name: 'Blue Dart', trackingNumber: null, deliveredOn: today }) });
});
