// Test round only, never merged (RAD-278, #1280, D-105 slice 5): a unit's own cost on its page and in the list. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { roleEmail, seedCompany, stateFor, withDb } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';
import { openingApprovalSpec } from '@radcore/lib-stock';
import { requestApproval } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [403, 409, 422] });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), letters = u.toLowerCase().replace(/\d/g, (n) => 'ghijklmnop'[Number(n)]!), today = indiaDate(new Date()), SCOOTER = `Own scooter ${u}`, SHOP = `Own shop ${u}`, BUYER = `Own buyer ${u}`, AWAY = `STORE2-${u}`, TITLE = 'Correct a serial';
const A = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `DEAR${n}-${u}`), B = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `CHEAP${n}-${u}`), id = { scooter: '', opened: '', rejects: '', shop: '', away: '', buyer: '' }; let batchA = '', batchB = '';
const N = (what: string, v: unknown) => console.log(`VO ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
const as = async <T>(browser: Browser, baseURL: string, who: string, work: (o: APIRequestContext) => Promise<T>) => { const c = await browser.newContext({ storageState: stateFor(who), baseURL }); try { return await work(c.request); } finally { await c.close(); } };
const main = (page: Page) => page.locator('#main'), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const fits = async (page: Page, what: string) => { for (const width of [1280, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); await expectAccessible(page); } await page.setViewportSize({ width: 1280, height: 800 }); };
const code = async (r: APIRequestContext, path: string, data: unknown) => { const x = await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); return x.ok() ? 'done' : ((await x.json()) as { code: string }).code; };
const lineOf = async (r: APIRequestContext, path: string, doc: string) => (await get<{ lines: { id: string }[] }>(r, `${path}/${doc}`, { id: doc })).lines[0]!.id;
const btn = (at: Page | Locator, name: string) => at.getByRole('button', { name, exact: true });
/** An invoiced delivery of these units: the delivery, its line, the invoice and its number. */
const sold = async (r: APIRequestContext, serials: string[], billed = true) => { const qty = String(serials.length), o = (await post(r, 'post', '/sales/orders', { partyId: id.buyer, businessDate: today, notes: null, lines: [{ itemId: id.scooter, qty, rate: '5000.00', discountPercent: '0' }] })).id; await post(r, 'post', `/sales/orders/${o}/confirm`, { id: o }); const d = (await post(r, 'post', '/sales/deliveries', { orderId: o, locationId: id.shop, businessDate: today, notes: null, lines: [{ orderLineId: await lineOf(r, '/sales/orders', o), qty, batches: [{ batchId: batchA, qty }], serials }] })).id; await post(r, 'post', `/sales/deliveries/${d}/post`, { id: d }); const line = await lineOf(r, '/sales/deliveries', d); if (!billed) return { d, line, i: '', no: '' }; const i = (await post(r, 'post', '/sales/invoices', { partyId: id.buyer, businessDate: today, notes: null, lines: [{ deliveryLineId: line, qty }] })).id; await post(r, 'post', `/sales/invoices/${i}/post`, { id: i }); return { d, line, i, no: (await get<{ number: string }>(r, `/sales/invoices/${i}`, { id: i })).number }; };
const ask = (r: APIRequestContext, x: { d: string; line: string }, serialOut: string, serialIn: string) => post<{ id: string; versionHash: string }>(r, 'post', `/sales/deliveries/${x.d}/swaps`, { id: x.d, deliveryLineId: x.line, serialOut, serialIn, reason: 'E2E: the wrong one was scanned' });
const agree = (browser: Browser, baseURL: string, k: { id: string; versionHash: string }) => as(browser, baseURL, 'owner', (o) => code(o, `/approvals/unit-swap/${k.id}/decision`, { id: k.id, decision: 'approve', versionHash: k.versionHash }));
/** The invoice's rows on the profit report: [sales, cost, profit]. */

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(200_000); await seedCompany(); await openYearFor(today);
  await as(browser, baseURL!, 'admin', async (r) => {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Own goods ${u}` });
    for (const [k, name] of [['scooter', SCOOTER], ['opened', `Own opened ${u}`]] as const) id[k] = (await post(r, 'post', '/items', { sku: `VO${k.toUpperCase()}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '400' })).id;
    id.shop = (await post(r, 'post', '/stock/locations', { code: `VO-${u}`, name: SHOP, kind: 'store' })).id; const units = (list: string[]) => list.map((serialNo) => ({ serialNo, chassisNo: `CH${serialNo}` }));
    id.rejects = (await post(r, 'post', '/stock/locations', { code: `VOR-${u}`, name: `Own rejects ${u}`, kind: 'rejected' })).id; id.away = (await post(r, 'post', '/stock/locations', { code: `VOA-${u}`, name: `Own store ${u}`, kind: 'store' })).id; await receiveStock([{ itemId: id.scooter, qty: '9', rate: '612', units: units(A) }], id.shop, today); batchB = (await receiveStock([{ itemId: id.scooter, qty: '9', rate: '437', units: units(B) }], id.shop, today))[id.scooter]!; batchA = batchB; await receiveStock([{ itemId: id.scooter, qty: '1', rate: '600', units: units([AWAY]) }], id.away, today);
    id.buyer = (await post(r, 'post', '/parties', { name: BUYER, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    await post(r, 'put', `/parties/${id.buyer}/credit`, { id: id.buyer, creditDays: 30, creditLimit: '100000.00', reason: 'E2E: terms' });
    const list = await post<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Own list ${u}`, taxInclusive: false }); await post(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [id.scooter].map((itemId) => ({ itemId, rate: '5000.00' })) }); await post(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    await as(browser, baseURL!, 'owner', async (o) => { const ask = (await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/price-list', { filter: {}, limit: 100 })).items.find((p) => p.recordId === list.draftId)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/price-list/${ask}`, { id: ask }); await post(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); await post(o, 'put', `/sales/party-price-lists/${id.buyer}`, { partyId: id.buyer, priceListId: list.id, reason: 'E2E: price list' }); });
  });
});

type Row = { id: string; serialNo: string; ownership: string; locationId: string | null; cost: unknown };
const row = async (r: APIRequestContext, serial: string) => (await get<{ items: Row[] }>(r, '/stock/units', { filter: { search: serial }, limit: 10 })).items.find((i) => i.serialNo === serial)!;
/** What the list and the unit's page say a unit cost, on the API and on both screens. */
const says = async (page: Page, r: APIRequestContext, serial: string, cost: string) => {
  const x = await row(r, serial), one = await get<Row>(r, `/stock/units/${x.id}`, { id: x.id }); expect([x.cost, one.cost], serial).toEqual([cost, cost]);
  await find(page, serial); await expect(page.getByRole('row').filter({ hasText: serial }).getByRole('cell').last(), `${serial} in the list`).toHaveText(`₹${cost}`);
  await page.goto(`/stock/units/${x.id}`); await expect(main(page).locator('dt', { hasText: /^Unit cost$/ }).locator('xpath=following-sibling::dd[1]'), `${serial} on its page`).toHaveText(`₹${cost}`); return x; };
const find = async (page: Page, serial: string) => { await page.goto('/stock/units'); await page.getByRole('radio', { name: 'All', exact: true }).or(btn(main(page), 'All')).first().click(); await page.getByLabel('Serial or chassis number (the start of it)').fill(serial); await btn(main(page), 'Show').click(); await expect(page.getByRole('row').filter({ hasText: serial })).toHaveCount(1); };

test('o1 two of one model at two prices: each shows its own, and both screens fit', async ({ page, request }) => {
  await says(page, request, A[0]!, '612.00'); await says(page, request, B[0]!, '437.00'); await fits(page, 'the unit page');
  await find(page, A[0]!); await fits(page, 'the units list');
  const cell = page.getByRole('row').filter({ hasText: A[0]! }).getByRole('cell').last();
  N('the cost cell at 1280', await cell.evaluate((e) => { const b = e.getBoundingClientRect(); return { right: Math.round(b.right), wide: innerWidth, align: getComputedStyle(e).textAlign, text: e.textContent }; }));
  N('what the list offers to group by', await main(page).locator('option').allTextContents());
});
test('o2 sold, each keeps the cost it left at; brought back, it has it still', async ({ page, request, browser, baseURL }) => {
  const x = await sold(request, [A[1]!]), y = await sold(request, [B[1]!]); expect((await says(page, request, A[1]!, '612.00')).ownership).toBe('customer'); expect((await says(page, request, B[1]!, '437.00')).ownership).toBe('customer'); expect(x.no).not.toBe(y.no);
  const line = await lineOf(request, '/sales/invoices', y.i), { id: n } = await post(request, 'post', '/sales/credit-notes', { invoiceId: y.i, kind: 'goods', businessDate: today, locationId: id.rejects, reason: 'E2E: brought back', refund: null, lines: [{ invoiceLineId: line, qty: '1', batches: [{ batchId: batchB, qty: '1' }], serials: [B[1]] }] }), k = await post<{ id: string; versionHash: string }>(request, 'post', `/sales/credit-notes/${n}/approval`, { id: n });
  expect(await as(browser, baseURL!, 'owner', (o) => code(o, `/approvals/credit-note/${k.id}/decision`, { id: k.id, decision: 'approve', versionHash: k.versionHash }))).toBe('done');
  const back = await says(page, request, B[1]!, '437.00'); expect([back.ownership, back.locationId]).toEqual(['ours', id.rejects]);
});
test('o3 swapped: the one that comes back and the one that goes each show their own', async ({ page, request, browser, baseURL }) => {
  const x = await sold(request, [A[2]!]); expect(await agree(browser, baseURL!, await ask(request, x, A[2]!, B[2]!))).toBe('done');
  expect((await says(page, request, A[2]!, '612.00')).ownership).toBe('ours'); expect((await says(page, request, B[2]!, '437.00')).ownership).toBe('customer');
});
test.skip('o4 put in at opening: three for 1,000 in all share it to the paisa', async ({ page, request, browser, baseURL }) => {
  const list = [1, 2, 3].map((n) => `OPEN${n}-${u}`), made = await withDb(async (db) => {
    const { rows: [who] } = await db.query<{ id: string }>('select id from radcore.users where email = $1', [roleEmail('admin')]); await db.query("select set_config('app.principal', $1, true)", [`user:${who!.id}`]);
    const { rows: [doc] } = await db.query<{ id: string }>("insert into radcore.opening_balances (kind, business_date) values ('stock', $1) returning id", [today]);
    await db.query('insert into radcore.opening_balance_lines (opening_id, line_no, item_id, location_id, qty, value, units) values ($1, 1, $2, $3, 3, 1000, $4)', [doc!.id, id.opened, id.shop, JSON.stringify(list.map((serialNo) => ({ serialNo, chassisNo: `CH${serialNo}` })))]); return { who: who!.id, doc: doc!.id }; });
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e', max: 1 });
  try { const k = await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'user', userId: made.who, permissions: ['migration:write', 'cost:read', 'reports:read'] }, randomUUID(), (ctx) => requestApproval(ctx, openingApprovalSpec, made.doc));
    expect(await as(browser, baseURL!, 'owner', (o) => code(o, `/approvals/opening-balances/${k.id}/decision`, { id: k.id, decision: 'approve', versionHash: k.versionHash }))).toBe('done'); } finally { await app.end(); }
  const costs = []; for (const s of list) costs.push((await row(request, s)).cost as string); N('the opening units', costs); expect([...costs].sort()).toEqual(['333.33', '333.33', '333.34']); await says(page, request, list[2]!, costs[2]!);
});
for (const who of ['stores', 'sales', 'counter', 'accounts', 'owner']) test.skip(`o5 ${who}: the cost on both screens only with the right to it`, async ({ browser, baseURL }) => {
  const c = await browser.newContext({ storageState: stateFor(who), baseURL: baseURL! }); try {
    const mine = ((await (await c.request.get('/api/me', { headers: { 'sec-fetch-site': 'same-origin' } })).json()) as { permissions?: string[] }).permissions; N(`${who} holds`, [mine?.includes('stock:read'), mine?.includes('cost:read')]);
    const raw = async (input: object) => { const res = await c.request.get(`/api/stock/units?input=${q(input)}`, { headers: { 'sec-fetch-site': 'same-origin' } }); return { status: res.status(), text: await res.text() }; };
    const plain = await raw({ filter: { search: A[0]! }, limit: 10 }); N(`${who} reads the units`, plain.status); if (plain.status === 403) { expect(['accounts']).toContain(who); return; }
    const sees = who === 'owner' || who === 'accounts'; expect(plain.text.includes('612.00'), plain.text.slice(0, 400)).toBe(sees);
    const tries = [{ filter: { search: A[0]!, cost: '612.00' }, limit: 10 }, { filter: { search: A[0]! }, sort: { column: 'cost', desc: true }, limit: 10 }]; for (const t of tries) { const a = await raw(t); N(`${who} asks by cost`, [a.status, a.text.slice(0, 90)]); if (!sees) expect(a.text).not.toContain('612.00'); }
    const page = await c.newPage(), heard: string[] = []; page.on('response', async (res) => { if (res.url().includes('/api/stock/units')) heard.push(await res.text().catch(() => '')); });
    await find(page, A[0]!); await expect(page.getByRole('columnheader', { name: 'Unit cost' })).toHaveCount(sees ? 1 : 0); const list = flat(await main(page).innerText());
    await page.getByRole('link', { name: A[0]!, exact: true }).click(); await expect(main(page).getByText('Trail').first()).toBeVisible(); await expect(main(page).locator('dt', { hasText: /^Unit cost$/ })).toHaveCount(sees ? 1 : 0); const unit = flat(await main(page).innerText());
    if (!sees) { for (const text of [list, unit]) { expect(text).not.toContain('612.00'); expect(text).not.toMatch(/hidden|unit cost/i); } await page.waitForLoadState('networkidle'); expect(heard.length).toBeGreaterThan(1); for (const h of heard) expect(h).not.toContain('612.00'); await fits(page, `the unit page for ${who}`); await find(page, A[0]!); await fits(page, `the list for ${who}`); }
  } finally { await c.close(); } });
