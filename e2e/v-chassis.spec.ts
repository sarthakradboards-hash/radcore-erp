// Test round only, never merged (RAD-278, #1185): cancelling a write-off or a supplier return of a unit with a chassis number. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('owner'), actionTimeout: 20_000 });
test.describe.configure({ mode: 'serial', timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), f14 = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}A1Z`, GSTIN = `${f14}${gstinCheckChar(f14)}`;
const [KEPT, GONE, GOOD, BAD] = ['K', 'W', 'G', 'D'].map((x) => `${x}-${u}`) as [string, string, string, string], id = { item: '', shop: '', rejects: '', supplier: '' }; let batch = '';
const N = (what: string, v: unknown) => console.log(`VC ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
const as = async <T>(browser: Browser, baseURL: string, who: string, work: (o: APIRequestContext) => Promise<T>) => { const c = await browser.newContext({ storageState: stateFor(who), baseURL }); try { return await work(c.request); } finally { await c.close(); } };
const main = (page: Page) => page.locator('#main'), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const worth = async (r: APIRequestContext) => (await get<{ items: { locationId: string; qty: string; value: string }[] }>(r, '/reports/stock-valuation', { filter: { itemId: id.item }, limit: 50 })).items.filter((x) => Number(x.qty) !== 0).map((x) => [x.locationId === id.shop ? 'shop' : 'rejects', Number(x.qty), Number(x.value)]).sort();
/** The unit's own page: what it says of the unit, its chassis number with it. */
const unitSays = async (page: Page, r: APIRequestContext, serial: string) => { const x = (await get<{ items: { id: string; serialNo: string }[] }>(r, '/stock/units', { filter: { search: serial }, limit: 10 })).items.find((i) => i.serialNo === serial)!; await page.goto(`/stock/units/${x.id}`); await expect(main(page)).toContainText(`CH${serial}`); return flat(await main(page).innerText()); };
/** Cancels the document on its page, as a person does. */
const undo = async (page: Page, path: string) => { await page.goto(path); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await main(page).getByRole('button', { name: 'Cancel it', exact: true }).click(); const d = page.getByRole('dialog'); await d.getByLabel('Reason').fill('E2E: entered in error'); await d.getByRole('button', { name: 'Cancel it' }).click(); await expect(d).toHaveCount(0); await expect(main(page)).toContainText('Cancelled'); await expectAccessible(page); };

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(200_000); await seedCompany(); await openYearFor(today);
  await as(browser, baseURL!, 'owner', (o) => post(o, 'put', '/purchasing/order-limits', { role: 'admin', maxTotal: '10000000', reason: 'E2E: limit' }));
  await as(browser, baseURL!, 'admin', async (r) => {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Chassis goods ${u}` });
    id.item = (await post(r, 'post', '/items', { sku: `VC-${u}`, name: `Chassis scooter ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '50000' })).id;
    for (const [k, kind] of [['shop', 'store'], ['rejects', 'rejected']] as const) id[k] = (await post(r, 'post', '/stock/locations', { code: `VC${k[0]!.toUpperCase()}-${u}`, name: `Chassis ${k} ${u}`, kind })).id;
    id.supplier = (await post(r, 'post', '/parties', { name: `Chassis supplier ${u}`, kinds: ['supplier'], gstin: GSTIN, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    batch = (await receiveStock([{ itemId: id.item, qty: '2', rate: '50000', units: [KEPT, GONE].map((serialNo) => ({ serialNo, chassisNo: `CH${serialNo}` })) }], id.shop, today))[id.item]!;
  });
});

test('c1 an approved write-off cancelled on its page: the unit is back with its chassis number, and can be written off and cancelled again', async ({ page, request, browser, baseURL }) => {
  for (const round of [1, 2]) {
    const a = await as(browser, baseURL!, 'admin', async (r) => { const made = await post(r, 'post', '/stock/adjustments', { locationId: id.shop, businessDate: today, reason: 'E2E: burnt', lines: [{ itemId: id.item, qty: '1', batches: [{ batchId: batch, qty: '1' }], direction: 'out', condition: null, serials: [{ serialNo: GONE, chassisNo: null }] }] }); return { id: made.id, ask: await post<{ id: string; versionHash: string }>(r, 'post', `/stock/adjustments/${made.id}/approval`, { id: made.id }) }; });
    await post(request, 'post', `/approvals/stock-adjustment/${a.ask.id}/decision`, { id: a.ask.id, decision: 'approve', versionHash: a.ask.versionHash }); expect(await worth(request)).toEqual([['shop', 1, 50000]]); expect(await unitSays(page, request, GONE)).not.toContain('In stock');
    await undo(page, `/stock/adjustments/${a.id}`); expect(await worth(request)).toEqual([['shop', 2, 100000]]); const says = await unitSays(page, request, GONE); N(`round ${round}, the unit`, says.slice(0, 700)); expect(says).toContain('In stock'); expect(says).toContain('Batch B1'); await expectAccessible(page);
  }
});
test.describe('as admin, who may write supplier returns', () => { test.use({ storageState: stateFor('admin') });
test('c2 a rejected unit sent back to its supplier, then the return cancelled: it is in the rejects place with its chassis number', async ({ page, request, browser, baseURL }) => {
  const back = await as(browser, baseURL!, 'admin', async (r) => {
    const { id: o } = await post(r, 'post', '/purchasing/orders', { supplierId: id.supplier, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: id.item, qty: '2', rate: '50000.00' }] }); await post(r, 'post', `/purchasing/orders/${o}/place`, { id: o }); const ol = (await get<{ lines: { id: string }[] }>(r, `/purchasing/orders/${o}`, { id: o })).lines[0]!.id;
    const { id: g } = await post(r, 'post', '/purchasing/receipts', { orderId: o, businessDate: today, locationId: id.shop, rejectsLocationId: id.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: ol, received: '2' }] }), gl = (await get<{ lines: { id: string }[] }>(r, `/purchasing/receipts/${g}`, { id: g })).lines[0]!.id;
    await post(r, 'post', `/purchasing/receipts/${g}/post`, { id: g, lines: [{ lineId: gl, batches: [{ batchNo: 'L1', accepted: '1', rejected: '1' }], serials: [GOOD, BAD].map((serialNo) => ({ serialNo, chassisNo: `CH${serialNo}`, batchNo: 'L1', rejected: serialNo === BAD })), rejectReason: 'Dented' }] }); const batchId = (await get<{ lines: { batches: { batchId: string }[] }[] }>(r, `/purchasing/receipts/${g}`, { id: g })).lines[0]!.batches[0]!.batchId;
    const { id: b } = await post(r, 'post', '/purchasing/returns', { supplierId: id.supplier, businessDate: today, locationId: id.rejects, reason: 'Dented', notes: null, lines: [{ receiptLineId: gl, qty: '1', batches: [{ batchId, qty: '1' }], serials: [BAD] }] }); await post(r, 'post', `/purchasing/returns/${b}/post`, { id: b }); return b;
  });
  expect(await worth(request)).toEqual([['shop', 3, 150000]]); expect(await unitSays(page, request, BAD)).not.toContain('In stock');
  await undo(page, `/purchases/returns/${back}`); expect(await worth(request)).toEqual([['rejects', 1, 50000], ['shop', 3, 150000]]); const says = await unitSays(page, request, BAD); N('the returned unit', says.slice(0, 700)); expect(says).toContain(`Chassis rejects ${u}`); expect(says).toContain('In stock'); expect(says).toContain('Damaged'); await expectAccessible(page);
});
});
