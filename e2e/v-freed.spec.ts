// Test round only, never merged (RAD-278, #1268): goods come back no earlier than the day their invoice or return was cancelled. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import pg from 'pg';
import { priceListFrom } from '../tools/price-list-fixture.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [403, 409, 422] });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const ago = (n: number) => indiaDate(new Date(Date.now() - n * 86_400_000)), OUT = ago(3), BETWEEN = ago(2), FREED = ago(1), u = randomUUID().slice(0, 6).toUpperCase();
const id = { a: '', b: '', shop: '', buyer: '' }; let batch: Record<string, string> = {};
const RET = 'A return can’t be dated before its delivery, or before an invoice or return of these goods was cancelled.';
const CAN = 'The cancellation can’t be dated before the delivery, or before an invoice or return of its goods was cancelled.';
const N = (what: string, v: unknown) => console.log(`VF ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const send = (r: APIRequestContext, path: string, data: unknown, method: 'post' | 'put' = 'post') => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
const ok = async (r: APIRequestContext, path: string, data: unknown, method: 'post' | 'put' = 'post') => { const res = await send(r, path, data, method); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as { id: string }; };
const code = async (r: APIRequestContext, path: string, data: unknown) => { const res = await send(r, path, data); return res.ok() ? 'done' : ((await res.json()) as { code: string }).code; };
const read = async <T,>(r: APIRequestContext, path: string, i: string) => { const res = await r.get(`/api${path}/${i}?input=${encodeURIComponent(JSON.stringify({ id: i }))}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; };
const as = async <T,>(browser: Browser, baseURL: string, who: string, work: (o: APIRequestContext) => Promise<T>) => { const c = await browser.newContext({ storageState: stateFor(who), baseURL }); try { return await work(c.request); } finally { await c.close(); } };
const main = (page: Page) => page.locator('#main'), btn = (at: Page | Locator, name: string) => at.getByRole('button', { name, exact: true });
const fits = async (page: Page, what: string) => { for (const width of [1280, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.soft.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); await expectAccessible(page); } await page.setViewportSize({ width: 1280, height: 800 }); };
const status = async (r: APIRequestContext, path: string, i: string) => (await read<{ status: string }>(r, path, i)).status;
type Sent = { d: string; lines: string[] };
/** A delivery of 3 of each item, posted, dated OUT. */
const sent = async (r: APIRequestContext, items: ('a' | 'b')[] = ['a']): Promise<Sent> => {
  const o = (await ok(r, '/sales/orders', { partyId: id.buyer, businessDate: OUT, notes: null, lines: items.map((k) => ({ itemId: id[k], qty: '3', rate: '1000.00', discountPercent: '0' })) })).id; await ok(r, `/sales/orders/${o}/confirm`, { id: o });
  const of = (await read<{ lines: { id: string }[] }>(r, '/sales/orders', o)).lines, d = (await ok(r, '/sales/deliveries', { orderId: o, locationId: id.shop, businessDate: OUT, notes: null, lines: of.map((l, n) => ({ orderLineId: l.id, qty: '3', batches: [{ batchId: batch[id[items[n]!]], qty: '3' }], serials: [] })) })).id;
  await ok(r, `/sales/deliveries/${d}/post`, { id: d }); return { d, lines: (await read<{ lines: { id: string }[] }>(r, '/sales/deliveries', d)).lines.map((l) => l.id) };
};
/** The line billed on OUT by the Owner, and that invoice cancelled on `on`. */
const billedThenFreed = (browser: Browser, baseURL: string, x: Sent, on = FREED) => as(browser, baseURL, 'owner', async (o) => { const i = (await ok(o, '/sales/invoices', { partyId: id.buyer, businessDate: OUT, notes: null, lines: [{ deliveryLineId: x.lines[0], qty: '3' }] })).id; await ok(o, `/sales/invoices/${i}/post`, { id: i }); await ok(o, `/sales/invoices/${i}/cancel`, { id: i, businessDate: on, reason: 'E2E: billed in error' }); });
const back = (x: Sent, businessDate: string, n = 0, k: 'a' | 'b' = 'a') => ({ deliveryId: x.d, locationId: id.shop, businessDate, notes: null, lines: [{ deliveryLineId: x.lines[n], qty: '1', batches: [{ batchId: batch[id[k]], qty: '1' }], serials: [] }] });
const cancel = (x: Sent, businessDate: string) => ({ id: x.d, businessDate, reason: 'E2E: wrong customer' });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(200_000); await seedCompany(); await openYearFor(OUT); await openYearFor(ago(0));
  await as(browser, baseURL!, 'admin', async (r) => {
    await ok(r, '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }, 'put'); const categoryId = (await ok(r, '/item-categories', { name: `Freed goods ${u}` })).id;
    for (const k of ['a', 'b'] as const) id[k] = (await ok(r, '/items', { sku: `VF${k.toUpperCase()}-${u}`, name: `Freed part ${k.toUpperCase()} ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '400' })).id;
    id.shop = (await ok(r, '/stock/locations', { code: `VF-${u}`, name: `Freed shop ${u}`, kind: 'store' })).id; batch = await receiveStock([{ itemId: id.a, qty: '60', rate: '400' }, { itemId: id.b, qty: '20', rate: '400' }], id.shop, OUT);
    id.buyer = (await ok(r, '/parties', { name: `Freed buyer ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    await ok(r, `/parties/${id.buyer}/credit`, { id: id.buyer, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' }, 'put');
  });
  const su = new pg.Pool({ connectionString: process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e', max: 1 }); try { await priceListFrom(su, OUT, { [id.a]: '1000.00', [id.b]: '1000.00' }, { partyId: id.buyer }); } finally { await su.end(); }
});

test('f1 a new return typed on the screen: dated before the invoice’s cancellation it is refused and the typing stays; that day saves and posts', async ({ page, request, browser, baseURL }) => {
  const x = await sent(request); await billedThenFreed(browser, baseURL!, x);
  await page.goto(`/sales/delivery-returns/new?deliveryId=${x.d}`); const date = main(page).getByLabel('Date', { exact: false }).first(), qty = main(page).getByLabel('Quantity coming back'), save = btn(main(page), 'Save the return');
  await main(page).getByLabel('Return to').selectOption(id.shop); await qty.fill('1'); await main(page).getByLabel(/^Into batch/).fill('1'); await main(page).getByLabel('Notes').fill('typed by hand');
  for (const day of [OUT, BETWEEN]) { await date.fill(day); await save.click(); await expect(main(page), day).toContainText(RET); N(`refused on ${day}`, flat(await main(page).innerText())); expect([await date.inputValue(), await qty.inputValue(), await main(page).getByLabel('Notes').inputValue()]).toEqual([day, '1', 'typed by hand']); }
  await fits(page, 'the refused return'); await date.fill(FREED); await save.click(); await page.waitForURL(/delivery-returns\/[0-9a-f-]{36}$/); await btn(main(page), 'Post').click(); await btn(page.getByRole('dialog'), 'Post').click(); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(main(page)).toContainText(/DR\//);
});
test('f2 a return drafted before the goods were billed: its posting is refused until its date is changed', async ({ page, request, browser, baseURL }) => {
  const x = await sent(request), r = (await ok(request, '/sales/delivery-returns', back(x, OUT))).id; await billedThenFreed(browser, baseURL!, x);
  await page.goto(`/sales/delivery-returns/${r}`); await btn(main(page), 'Post').click(); const w = page.getByRole('dialog'); await btn(w, 'Post').click(); await expect(w).toContainText(RET); N('posting refused', flat(await w.innerText())); await fits(page, 'posting refused'); expect(await status(request, '/sales/delivery-returns', r)).toBe('draft');
  await page.goto(`/sales/delivery-returns/${r}/edit`); const date = main(page).getByLabel('Date', { exact: false }).first(); await expect(date).toHaveValue(OUT); await date.fill(BETWEEN); await btn(main(page), 'Save the return').or(main(page).getByRole('button', { name: /^Save/ })).first().click(); await expect(main(page)).toContainText(RET);
  await date.fill(FREED); await main(page).getByRole('button', { name: /^Save/ }).first().click(); await page.waitForURL(new RegExp(`${r}$`)); await btn(main(page), 'Post').click(); await btn(page.getByRole('dialog'), 'Post').click(); await expect.poll(() => status(request, '/sales/delivery-returns', r)).toBe('posted');
});
test('f3 stores cancels the delivery on the screen: refused before the invoice’s cancellation, done on that day', async ({ request, browser, baseURL }) => {
  const x = await sent(request); await billedThenFreed(browser, baseURL!, x); const c = await browser.newContext({ storageState: stateFor('stores'), baseURL: baseURL! });
  try {
    const page = await c.newPage(); await page.goto(`/sales/deliveries/${x.d}`); await btn(main(page), 'More').click(); await page.getByRole('menuitem', { name: 'Cancel the delivery' }).click(); const w = page.getByRole('dialog'), date = w.getByLabel('Cancellation date'); await w.getByLabel('Reason').fill('E2E: wrong customer');
    for (const day of [OUT, BETWEEN]) { await date.fill(day); await btn(w, 'Cancel the delivery').click(); await expect(w, day).toContainText(CAN); N(`cancel refused on ${day}`, flat(await w.innerText())); expect(await date.inputValue()).toBe(day); await expect(w.getByLabel('Reason')).toHaveValue('E2E: wrong customer'); }
    await fits(page, 'cancel refused'); expect(await status(request, '/sales/deliveries', x.d)).toBe('posted'); await date.fill(FREED); await btn(w, 'Cancel the delivery').click(); await expect(w).toHaveCount(0); await expect.poll(() => status(request, '/sales/deliveries', x.d)).toBe('cancelled');
  } finally { await c.close(); }
});
test('f4 a cancelled return frees its goods on its own day; goods never billed, or on another line, keep the delivery’s day', async ({ request, browser, baseURL }) => {
  const x = await sent(request), r = (await ok(request, '/sales/delivery-returns', back(x, OUT))).id; await ok(request, `/sales/delivery-returns/${r}/post`, { id: r }); await ok(request, `/sales/delivery-returns/${r}/cancel`, { id: r, businessDate: FREED, reason: 'E2E: entered by mistake' });
  expect([await code(request, '/sales/delivery-returns', back(x, BETWEEN)), await code(request, `/sales/deliveries/${x.d}/cancel`, cancel(x, BETWEEN)), await code(request, `/sales/deliveries/${x.d}/cancel`, cancel(x, FREED))]).toEqual(['date_before_source', 'date_before_source', 'done']);
  const two = await sent(request, ['a', 'b']); await billedThenFreed(browser, baseURL!, two);
  const other = (await ok(request, '/sales/delivery-returns', back(two, OUT, 1, 'b'))).id; await ok(request, `/sales/delivery-returns/${other}/post`, { id: other }); expect(await code(request, '/sales/delivery-returns', back(two, OUT))).toBe('date_before_source');
  const plain = await sent(request); expect(await code(request, `/sales/deliveries/${plain.d}/cancel`, cancel(plain, OUT))).toBe('done');
  const same = await sent(request); await billedThenFreed(browser, baseURL!, same, OUT); expect(await code(request, '/sales/delivery-returns', back(same, OUT)), 'cancelled the day it was billed').toBe('done');
});
