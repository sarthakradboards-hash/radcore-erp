// Test round only, never merged (RAD-278, #1161, D-001 slice 2): an overseas supplier's order in its currency. Made-up data.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [400, 409, 422] });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), ITEM = `Abroad cell ${u}`, US = `Abroad dollar ${u}`, EU = `Abroad euro ${u}`, HOME = `Abroad local ${u}`;
const id = { item: '', us: '', eu: '', home: '', shop: '', rejects: '', order: '' };
const N = (what: string, v: unknown) => console.log(`VO ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const send = (r: APIRequestContext, method: 'post' | 'patch' | 'put', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
const ok = async (r: APIRequestContext, path: string, data: unknown, method: 'post' | 'patch' | 'put' = 'post') => { const res = await send(r, method, path, data); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as { id: string }; };
const no = async (r: APIRequestContext, path: string, data: unknown) => { const res = await send(r, 'post', path, data), b = (await res.json()) as { code?: string }; return [res.status(), b.code ?? 'made']; };
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${encodeURIComponent(JSON.stringify(input))}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
type Order = { status: string; currency: string | null; fxRate: string | null; lines: { id: string; rate: string; foreignRate: string | null }[]; amounts: { total: string | null; cgst: string | null; igst: string | null } };
const read = async (r: APIRequestContext) => { const o = await get<Order>(r, `/purchasing/orders/${id.order}`, { id: id.order }); return [o.currency, Number(o.fxRate), Number(o.lines[0]!.foreignRate), Number(o.lines[0]!.rate), Number(o.amounts.total)]; };
const party = (name: string, extra: object) => ({ name, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null, ...extra });
const main = (page: Page) => page.locator('#main'), btn = (at: Page | Locator, n: string) => at.getByRole('button', { name: n, exact: true });
const fits = async (page: Page, what: string) => { for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
const facts = (page: Page, label: string) => page.evaluate((l) => [...document.querySelectorAll('#main dl dt')].find((x) => x.textContent === l)?.nextElementSibling?.textContent ?? 'no such row', label);
const pick = async (page: Page, label: string, text: string) => { await page.getByRole('combobox', { name: label }).first().fill(text); await page.getByRole('option', { name: text }).first().click(); };
const cur = (page: Page) => main(page).getByLabel('Currency', { exact: true }), fx = (page: Page) => main(page).getByLabel('Rupees for 1 unit of the currency', { exact: true }), rate = (page: Page) => main(page).getByLabel('Rate', { exact: true }).first(), qty = (page: Page) => main(page).getByLabel('Quantity', { exact: true }).first();

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await seedCompany(); await openYearFor(today); const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = c.request; const o = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }); await ok(o.request, '/purchasing/order-limits', { role: 'admin', maxTotal: '10000000', reason: 'E2E: limit' }, 'put'); await o.close();
  try {
    await ok(r, '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }, 'put'); const { id: categoryId } = await ok(r, '/item-categories', { name: `Abroad goods ${u}` });
    id.item = (await ok(r, '/items', { sku: `VO-${u}`, name: `${ITEM} lithium battery pack 48 V 20 Ah with charger`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' })).id;
    id.eu = (await ok(r, '/parties', party(EU, { overseas: true, stateCode: '96', country: 'Germany', currency: 'EUR' }))).id; id.home = (await ok(r, '/parties', party(HOME, {}))).id;
    id.shop = (await ok(r, '/stock/locations', { code: `VA-${u}`, name: `Abroad shop ${u}`, kind: 'store' })).id; id.rejects = (await ok(r, '/stock/locations', { code: `VOR-${u}`, name: `Abroad rejects ${u}`, kind: 'rejected' })).id;
  } finally { await c.close(); }
});

test('o1 the printed order, both papers: an ordinary one and one with long names and large figures', async ({ request }) => {
  const long = (await ok(request, '/parties', party(`Shenzhen Brightway Electronics and Battery Manufacturing ${u}`, { overseas: true, stateCode: '96', country: 'China', currency: 'USD', addressLine1: 'Building 12, Longhua Industrial Park', addressLine2: 'Minzhi Street', city: 'Shenzhen' }))).id;
  const make = async (what: string, supplierId: string, currency: string, fxRate: string, lines: [string, string][]) => {
    const o = (await ok(request, '/purchasing/orders', { supplierId, businessDate: today, expectedBy: today, notes: 'Pack each unit in its own box.', currency, fxRate, lines: lines.map(([qty, rate]) => ({ itemId: id.item, qty, rate })) })).id; await ok(request, `/purchasing/orders/${o}/place`, { id: o });
    for (const paper of ['a4', 'thermal80']) { const res = await request.get(`/api/purchasing/orders/${o}/pdf?input=${encodeURIComponent(JSON.stringify({ paper }))}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${what} ${paper}`).toBe(200); expect(res.headers()['content-type']).toContain('application/pdf'); mkdirSync('e2e/pictures', { recursive: true }); writeFileSync(`e2e/pictures/order-${what}-${paper}.pdf`, await res.body()); }
  };
  await make('plain', id.eu, 'EUR', '0.5', [['2', '10.5'], ['10', '125'], ['1', '1250.75']]); await make('awkward', long, 'USD', '0.0001', [['1000', '1234.123456'], ['250', '98765.4321'], ['3', '0.123456']]);
});
