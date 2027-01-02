// Test round only, never merged (RAD-278, #1198, D-105): a quick bill naming a unit is judged by that unit's own cost. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [409, 422] });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), SCOOTER = `Dear scooter ${u}`, PART = `Dear part ${u}`, SHOP = `Dear shop ${u}`, BUYER = `Dear buyer ${u}`;
const C = [1, 2, 3].map((n) => `CHEAP${n}-${u}`), D = [1, 2].map((n) => `DEAR${n}-${u}`), id = { scooter: '', part: '', shop: '', buyer: '' }; let batch = '', partBatch = '';
const N = (what: string, v: unknown) => console.log(`VD ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
const as = async <T>(browser: Browser, baseURL: string, who: string, work: (o: APIRequestContext) => Promise<T>) => { const c = await browser.newContext({ storageState: stateFor(who), baseURL }); try { return await work(c.request); } finally { await c.close(); } };
const main = (page: Page) => page.locator('#main'), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const cogs = async (r: APIRequestContext) => Number((await get<{ expenses: { name: string; amount: string }[] }>(r, '/reports/profit-and-loss', { from: today, to: today })).expenses.find((x) => x.name === 'Cost of Goods Sold')?.amount ?? 0);
const BELOW = 'A line is priced below the item’s cost', HOLD = 'Hold it for approval, then complete';
const btn = (page: Page, name: string) => main(page).getByRole('button', { name, exact: true });
const fits = async (page: Page, what: string) => { for (const width of [1366, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
/** Where a unit is now: 'ours' while it is still in the shop. */
const unit = async (r: APIRequestContext, serial: string) => { const x = (await get<{ items: Record<string, unknown>[] }>(r, '/stock/units', { filter: { search: serial }, limit: 10 })).items.find((i) => i['serialNo'] === serial)!; return [x['ownership'], x['locationId'] === id.shop]; };
const bill = (lines: { item?: 'scooter' | 'part'; rate: string; serials: string[] }[], paid?: string) => ({ partyId: id.buyer, businessDate: today, locationId: id.shop, notes: null, lines: lines.map((l) => ({ itemId: id[l.item ?? 'scooter'], qty: String(Math.max(1, l.serials.length)), rate: l.rate, discountPercent: '0', batches: [{ batchId: l.item === 'part' ? partBatch : batch, qty: String(Math.max(1, l.serials.length)) }], serials: l.serials })), payments: paid === undefined ? [] : [{ method: 'cash', amount: paid }] });
const issues = async (r: APIRequestContext, lines: Parameters<typeof bill>[0]) => (await post<{ issues: string[] }>(r, 'post', '/sales/quick-bills/preview', bill(lines))).issues;
/** The counter with this item on the ticket at this rate, for the named buyer. */
const start = async (page: Page, sku: string, name: string, rate: string) => {
  await page.goto('/sales/quick-bill'); const leave = page.getByLabel('Goods leave from'); await expect(leave.locator('option', { hasText: SHOP })).toHaveCount(1); await leave.selectOption({ label: SHOP });
  const who = page.getByRole('combobox', { name: 'Named customer' }); await who.fill(BUYER); await page.getByRole('option', { name: BUYER, exact: true }).click(); await expect(who).toHaveValue(BUYER);
  const s = page.getByRole('searchbox', { name: 'Search or scan' }); await s.fill(sku); await s.press('Enter'); const line = page.getByRole('group', { name }); await expect(line.getByLabel('Rate before GST')).toHaveValue('450.00'); await line.getByLabel('Rate before GST').fill(rate); return line;
};
const pay = async (page: Page) => { await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await expect(page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount')).not.toHaveValue(''); };

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(200_000); await seedCompany(); await openYearFor(today);
  await as(browser, baseURL!, 'admin', async (r) => {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Dear goods ${u}` });
    for (const [k, name] of [['scooter', SCOOTER], ['part', PART]] as const) id[k] = (await post(r, 'post', '/items', { sku: `VD${k.toUpperCase()}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: k === 'scooter', hasChassis: k === 'scooter', purchasePrice: '400' })).id;
    id.shop = (await post(r, 'post', '/stock/locations', { code: `VD-${u}`, name: SHOP, kind: 'store' })).id; const units = (list: string[]) => list.map((serialNo) => ({ serialNo, chassisNo: `CH${serialNo}` }));
    // Three at 400 and two at 600, so the average is 480; the part all at 400.
    await receiveStock([{ itemId: id.scooter, qty: '3', rate: '400', units: units(C) }], id.shop, today); batch = (await receiveStock([{ itemId: id.scooter, qty: '2', rate: '600', units: units(D) }], id.shop, today))[id.scooter]!; partBatch = (await receiveStock([{ itemId: id.part, qty: '5', rate: '400' }], id.shop, today))[id.part]!;
    id.buyer = (await post(r, 'post', '/parties', { name: BUYER, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    await post(r, 'put', `/parties/${id.buyer}/credit`, { id: id.buyer, creditDays: 30, creditLimit: '100000.00', reason: 'E2E: terms' });
    const list = await post<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Dear list ${u}`, taxInclusive: false }); await post(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [id.scooter, id.part].map((itemId) => ({ itemId, rate: '450.00' })) }); await post(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    await as(browser, baseURL!, 'owner', async (o) => { const ask = (await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/price-list', { filter: {}, limit: 100 })).items.find((p) => p.recordId === list.draftId)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/price-list/${ask}`, { id: ask }); await post(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); await post(o, 'put', `/sales/party-price-lists/${id.buyer}`, { partyId: id.buyer, priceListId: list.id, reason: 'E2E: price list' }); });
  });
});

test('d1 what needs approval: the named unit’s own cost decides, the dearest of several, and the average where none is named', async ({ request }) => {
  const one = (rate: string, ...serials: string[]) => issues(request, [{ rate, serials }]);
  const seen = { dearAt550: await one('550.00', D[0]!), dearAt600: await one('600.00', D[0]!), cheapAt450: await one('450.00', C[0]!), cheapDearAt550: await one('550.00', C[0]!, D[0]!), none550: await one('550.00'), none470: await one('470.00'), twoLines: await issues(request, [{ rate: '450.00', serials: [C[0]!] }, { rate: '550.00', serials: [D[0]!] }]), part: await issues(request, [{ item: 'part', rate: '450.00', serials: [] }]) }; N('what each needs', seen);
  expect(seen).toEqual({ dearAt550: ['below_cost'], dearAt600: [], cheapAt450: [], cheapDearAt550: ['below_cost'], none550: [], none470: ['below_cost'], twoLines: ['below_cost'], part: [] });
});
test('d2 the dear unit at 550: the bill asks for approval on the screen, is refused if saved, held, approved by another person and completed', async ({ page, request, browser, baseURL }) => {
  const line = await start(page, `VDSCOOTER-${u}`, SCOOTER, '550.00'), cheap = line.getByRole('checkbox', { name: new RegExp(C[0]!) }), dear = line.getByRole('checkbox', { name: new RegExp(D[0]!) }), asks = main(page).getByText(BELOW); const before = await cogs(request);
  const read = () => page.waitForResponse((x) => x.url().includes('/quick-bills/preview') && (x.request().postData() ?? '').includes(C[0]!)); const first = read(); await cheap.check(); await first; await page.waitForTimeout(600); await expect(asks).toHaveCount(0);
  await cheap.uncheck(); await dear.check(); await expect(asks.first()).toBeVisible(); await expect(main(page)).toContainText('This bill needs someone’s approval:'); N('the ticket says', flat(await main(page).innerText()).slice(0, 700)); expect(await main(page).innerText()).not.toMatch(/600\.00|480\.00/); await fits(page, 'the ticket');
  await pay(page); const hold = page.getByRole('radio', { name: HOLD }); await expect(hold).toBeVisible(); await page.getByRole('radio', { name: 'Save it now' }).check(); await btn(page, 'Validate').click(); await expect(main(page)).toContainText('This bill needs someone else’s approval for an override; hold it to ask for one'); expect(await unit(request, D[0]!)).toEqual(['ours', true]); await expectAccessible(page);
  await hold.check(); await fits(page, 'held or saved'); await btn(page, 'Hold for approval').click(); await expect(page.getByText('Bill held for approval. Complete it from Held bills once it is approved.').first()).toBeVisible();
  const row = main(page).getByRole('row').filter({ hasText: BUYER }); await expect(row).toContainText('Waiting'); N('held', flat(await row.innerText())); await expect(row.getByRole('button', { name: /^Complete/ })).toHaveCount(0); expect(await unit(request, D[0]!)).toEqual(['ours', true]);
  const c = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try { const o = await c.newPage(); await o.goto('/sales/approvals'); const orders = o.getByRole('region', { name: 'Order overrides' }); await orders.getByRole('button', { name: /^Review/ }).last().click(); await expect(main(o)).toContainText(BELOW); await expect(main(o)).toContainText(SCOOTER); N('the approver sees', flat(await orders.innerText()).slice(0, 700)); await expectAccessible(o); await orders.getByRole('button', { name: 'Approve', exact: true }).click(); await o.getByRole('dialog').or(o.getByRole('alertdialog')).getByRole('button', { name: 'Approve', exact: true }).click(); await expect(o.getByRole('dialog').or(o.getByRole('alertdialog'))).toHaveCount(0); await expect(orders).not.toContainText('The document changed'); } finally { await c.close(); }
  await page.goto('/sales/quick-bill'); await expect(row).toContainText('Approved'); await row.getByRole('button', { name: `Complete the bill for ${BUYER}` }).click(); const d = page.getByRole('dialog'); await expectAccessible(page); await d.getByRole('button', { name: 'Complete the bill' }).click(); await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible(); N('completed', flat(await main(page).innerText()).slice(0, 400)); await expect(main(page)).toContainText('₹0.00');
  expect(await unit(request, D[0]!)).not.toEqual(['ours', true]); expect(await cogs(request) - before).toBe(600); expect((await get<{ items: { partyId: string }[] }>(request, '/sales/quick-bills/held', { filter: {}, limit: 100 })).items.filter((h) => h.partyId === id.buyer)).toEqual([]);
});
test('d3 ordinary bills save at once: a cheap unit under the average but over its own cost, and a part', async ({ page, request }) => {
  const before = await cogs(request);
  for (const [sku, name, serial] of [[`VDSCOOTER-${u}`, SCOOTER, C[1]!], [`VDPART-${u}`, PART, null]] as const) {
    const line = await start(page, sku, name, '450.00'); if (serial !== null) await line.getByRole('checkbox', { name: new RegExp(serial) }).check(); await pay(page); await expect(page.getByRole('radio', { name: HOLD })).toHaveCount(0); await expect(main(page).getByText(BELOW)).toHaveCount(0); await btn(page, 'Validate').click(); await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible(); if (serial !== null) expect(await unit(request, serial)).not.toEqual(['ours', true]); N(`saved ${name}`, flat(await main(page).innerText()).slice(0, 200));
  }
  expect(await cogs(request) - before).toBe(800);
});
test('d4 the server: a bill that needs nothing isn’t held, one held isn’t completed before its approval, and a held one can be thrown away', async ({ page, request }) => {
  const send = async (path: string, data: unknown) => { const r = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }), b = (await r.json()) as { code?: string; orderId?: string }; return { code: b.code ?? 'done', orderId: b.orderId ?? '' }; };
  expect((await send('/sales/quick-bills/hold', bill([{ rate: '450.00', serials: [C[2]!] }], '473.00'))).code).toBe('no_override_needed'); const held = await send('/sales/quick-bills/hold', bill([{ rate: '550.00', serials: [D[1]!] }], '578.00')); expect(held.code).toBe('done');
  expect((await send(`/sales/quick-bills/${held.orderId}/complete`, { orderId: held.orderId, businessDate: today, approvalCodes: [] })).code).toBe('needs_override'); expect(await unit(request, D[1]!)).toEqual(['ours', true]);
  await page.goto('/sales/quick-bill'); const row = main(page).getByRole('row').filter({ hasText: BUYER }); await expect(row).toContainText('Waiting'); await row.getByRole('button', { name: `Discard the held bill for ${BUYER}` }).click(); await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button', { name: 'Discard', exact: true }).click(); await expect(row).toHaveCount(0); expect(await unit(request, D[1]!)).toEqual(['ours', true]);
});
