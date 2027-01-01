// Test round only, never merged (RAD-278, #1161, D-001 slice 2): an overseas supplier's order in its currency. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [400, 409, 422] });
test.describe.configure({ mode: 'serial', timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), ITEM = `Abroad cell ${u}`, US = `Abroad dollar ${u}`, EU = `Abroad euro ${u}`, HOME = `Abroad local ${u}`;
const id = { item: '', us: '', eu: '', home: '', shop: '', rejects: '', order: '' };
const N = (what: string, v: unknown) => console.log(`VA ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const send = (r: APIRequestContext, method: 'post' | 'patch' | 'put', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
const ok = async (r: APIRequestContext, path: string, data: unknown, method: 'post' | 'patch' | 'put' = 'post') => { const res = await send(r, method, path, data); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as { id: string }; };
const no = async (r: APIRequestContext, path: string, data: unknown) => { const res = await send(r, 'post', path, data), b = (await res.json()) as { code?: string }; return [res.status(), b.code ?? 'made']; };
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${encodeURIComponent(JSON.stringify(input))}`); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
type Order = { status: string; currency: string | null; fxRate: string | null; lines: { id: string; rate: string; foreignRate: string | null }[]; amounts: { total: string | null; cgst: string | null; igst: string | null } };
const read = async (r: APIRequestContext) => { const o = await get<Order>(r, `/purchasing/orders/${id.order}`, { id: id.order }); return [o.currency, Number(o.fxRate), Number(o.lines[0]!.foreignRate), Number(o.lines[0]!.rate), Number(o.amounts.total)]; };
const party = (name: string, extra: object) => ({ name, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null, ...extra });
const main = (page: Page) => page.locator('#main'), btn = (at: Page | Locator, n: string) => at.getByRole('button', { name: n, exact: true });
const fits = async (page: Page, what: string) => { for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
const facts = (page: Page, label: string) => page.evaluate((l) => [...document.querySelectorAll('#main dl dt')].find((x) => x.textContent === l)?.nextElementSibling?.textContent ?? 'no such row', label);
const pick = async (page: Page, label: string, text: string) => { await page.getByRole('combobox', { name: label }).first().fill(text); await page.getByRole('option', { name: text }).first().click(); };
const cur = (page: Page) => main(page).getByLabel('Currency', { exact: true }), fx = (page: Page) => main(page).getByLabel('Rupees for 1 unit of the currency', { exact: true }), rate = (page: Page) => main(page).getByLabel('Rate', { exact: true }).first(), qty = (page: Page) => main(page).getByLabel('Quantity', { exact: true }).first();

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = c.request;
  try {
    await ok(r, '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }, 'put'); const { id: categoryId } = await ok(r, '/item-categories', { name: `Abroad goods ${u}` });
    id.item = (await ok(r, '/items', { sku: `VA-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' })).id;
    id.eu = (await ok(r, '/parties', party(EU, { overseas: true, stateCode: '96', country: 'Germany', currency: 'EUR' }))).id; id.home = (await ok(r, '/parties', party(HOME, {}))).id;
    id.shop = (await ok(r, '/stock/locations', { code: `VA-${u}`, name: `Abroad shop ${u}`, kind: 'store' })).id; id.rejects = (await ok(r, '/stock/locations', { code: `VAR-${u}`, name: `Abroad rejects ${u}`, kind: 'rejected' })).id;
  } finally { await c.close(); }
});

test('a1 an overseas supplier is given a country and a currency; unticking takes both away', async ({ page, request }) => {
  await page.goto('/admin/parties'); await btn(page, 'New party').click(); const d = page.getByRole('dialog', { name: 'New party' }); await d.getByLabel('Name', { exact: true }).fill(US); await expect(d.getByLabel('Country', { exact: true })).toHaveCount(0); await d.getByLabel('Supplier', { exact: true }).check(); await d.getByLabel('Overseas supplier').check();
  await d.getByLabel('Country', { exact: true }).fill('China'); for (const bad of ['US', 'DOLLAR', 'INR']) { await d.getByLabel('Currency', { exact: true }).fill(bad); await btn(d, 'Save party').click(); await expect(d, bad).toContainText('Write the currency’s 3 letters, such as USD'); } await fits(page, 'the new party');
  await d.getByLabel('Currency', { exact: true }).fill('usd'); await btn(d, 'Save party').click(); await expect(page).toHaveURL(/\/admin\/parties\/[0-9a-f-]{36}$/); id.us = page.url().split('/').pop()!; await expect.poll(() => facts(page, 'Country')).toBe('China'); expect(await facts(page, 'Currency')).toBe('USD'); await fits(page, 'the party');
  await page.goto(`/admin/parties/${id.eu}`); await main(page).getByLabel('Overseas supplier').uncheck(); await expect(main(page).getByLabel('Currency', { exact: true })).toHaveCount(0); await main(page).getByLabel('Overseas supplier').check(); await main(page).getByLabel('Country', { exact: true }).fill('Germany'); await main(page).getByLabel('Currency', { exact: true }).fill('EUR'); await btn(page, 'Save party').click(); await expect.poll(() => facts(page, 'Currency')).toBe('EUR');
  const { id: gone } = await ok(request, '/parties', party(`Abroad moved ${u}`, { overseas: true, stateCode: '96', country: 'Japan', currency: 'JPY' })); await ok(request, `/parties/${gone}`, { id: gone, overseas: false, stateCode: '27' }, 'patch'); const now = await get<{ country: string | null; currency: string | null }>(request, `/parties/${gone}`, { id: gone }); expect([now.country, now.currency]).toEqual([null, null]); expect((await no(request, '/parties', party(`Bad ${u}`, { currency: 'USD' })))[0]).toBe(400);
});
test('a2 its order is written in dollars, shown in rupees, and placed', async ({ page, request }) => {
  await page.goto('/purchases/orders/new'); await expect(cur(page)).toHaveCount(0); await pick(page, 'Supplier', US); await expect(cur(page)).toHaveValue('USD'); await expect(fx(page)).toHaveValue(''); await pick(page, 'Item', ITEM); await expect(rate(page)).toHaveValue(''); await qty(page).fill('2'); await rate(page).fill('10.5');
  await btn(page, 'Save the draft').click(); await expect(main(page)).toContainText('This supplier is overseas: give the order’s currency and its rate.'); await expect(page).toHaveURL(/\/orders\/new$/);
  for (const bad of ['0', '-1', 'x']) { await fx(page).fill(bad); await btn(page, 'Save the draft').click(); await expect(main(page), bad).toContainText('Write what one unit of the currency is in rupees'); }
  await fx(page).fill('83.25'); await expect(main(page)).toContainText('₹1,748.25'); await fits(page, 'the order form'); await btn(page, 'Save the draft').click(); await expect(page).toHaveURL(/\/purchases\/orders\/[0-9a-f-]{36}$/); id.order = page.url().split('/').pop()!; expect(await read(request)).toEqual(['USD', 83.25, 10.5, 874.125, 1748]);
  await expect.poll(() => facts(page, 'Currency')).toBe('USD at ₹83.25'); await expect(main(page)).toContainText('(USD 10.5)'); N('the draft', flat(await main(page).innerText()).slice(0, 700)); await fits(page, 'the order');
  await main(page).getByRole('link', { name: 'Edit', exact: true }).click(); await expect(rate(page)).toHaveValue(/^10\.50?$/); await expect(cur(page)).toHaveValue('USD'); await expect(fx(page)).toHaveValue('83.25'); await fx(page).fill('80'); await expect(main(page)).toContainText('₹1,680.00'); await btn(page, 'Save the draft').click(); await expect.poll(() => facts(page, 'Currency')).toBe('USD at ₹80'); expect(await read(request)).toEqual(['USD', 80, 10.5, 840, 1680]);
  await btn(page, 'Confirm order').click(); await btn(page.getByRole('dialog').or(page.getByRole('alertdialog')), 'Confirm order').click(); await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(/^Purchase order \S+/); expect((await get<Order>(request, `/purchasing/orders/${id.order}`, { id: id.order })).status).toBe('placed');
  await page.goto(`/purchases/orders/${id.order}/edit`); await expect(cur(page)).toHaveValue('USD'); await rate(page).fill('11'); await main(page).getByRole('button', { name: /^Save/ }).click(); await expect(page).toHaveURL(new RegExp(`${id.order}$`)); expect(await read(request)).toEqual(['USD', 80, 11, 880, 1760]);
});
test('a3 it is received, and what its bill does is said', async ({ page, request }) => {
  const o = await get<Order>(request, `/purchasing/orders/${id.order}`, { id: id.order }), g = (await ok(request, '/purchasing/receipts', { orderId: id.order, businessDate: today, locationId: id.shop, rejectsLocationId: id.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: o.lines[0]!.id, received: '2' }] })).id;
  const line = (await get<{ lines: { id: string }[] }>(request, `/purchasing/receipts/${g}`, { id: g })).lines[0]!.id; await ok(request, `/purchasing/receipts/${g}/post`, { id: g, lines: [{ lineId: line, batches: [{ batchNo: null, accepted: '2', rejected: '0' }], serials: [], rejectReason: null }] });
  await page.goto(`/purchases/orders/${id.order}`); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForTimeout(1500); N('Create bill offered', await main(page).getByRole('link', { name: 'Create bill' }).count()); await page.goto(`/purchases/bills/new?orderId=${id.order}`); await page.waitForTimeout(2500); N('the bill form', flat(await main(page).innerText()).slice(0, 500));
});
test('a4 changing the supplier takes its own currency, or none', async ({ page, request }) => {
  await page.goto('/purchases/orders/new'); await pick(page, 'Supplier', US); await expect(cur(page)).toHaveValue('USD'); await fx(page).fill('83.25'); await pick(page, 'Supplier', HOME); await expect(cur(page)).toHaveCount(0); await pick(page, 'Item', ITEM); await qty(page).fill('1'); await rate(page).fill('100'); await expect(main(page)).toContainText('₹100.00'); await expect(main(page)).not.toContainText('₹8,325.00');
  await pick(page, 'Supplier', US); await expect(cur(page)).toHaveValue('USD'); await expect(fx(page)).toHaveValue(''); await fx(page).fill('83.25'); await pick(page, 'Supplier', EU); await page.waitForTimeout(1500); const kept = [await cur(page).inputValue(), await fx(page).inputValue()]; N('dollars chosen, then the euro supplier', kept); expect.soft(kept[0], 'the euro supplier’s own currency').toBe('EUR');
  const body = (supplierId: string, extra: object, r = '100') => ({ supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: id.item, qty: '1', rate: r }], ...extra });
  const out = [await no(request, '/purchasing/orders', body(id.home, { currency: 'USD', fxRate: '83' })), await no(request, '/purchasing/orders', body(id.us, {})), await no(request, '/purchasing/orders', body(id.us, { currency: 'USD', fxRate: null }))]; expect(out.map((x) => x[1])).toEqual(['currency_not_taken', 'currency_needed', 'currency_needed']);
  const huge = await no(request, '/purchasing/orders', body(id.us, { currency: 'USD', fxRate: '999999' }, '999999999999')); N('far too much', huge); expect.soft(huge[0]).toBeLessThan(500);
});
