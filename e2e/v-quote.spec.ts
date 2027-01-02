// Test round only, never merged (RAD-278, #1304, D-075): a sent quote's price is honoured after the list goes up. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { addDays, indiaDate } from '@radcore/lib-common';
import pg from 'pg';
import { priceListFrom } from '../tools/price-list-fixture.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor, withDb } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('sales'), actionTimeout: 20_000, expectedStatuses: [403, 409, 422] });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), DAY = addDays(today, -3), UP = `Quoted helmet ${u}`, DOWN = `Quoted bell ${u}`, OTHER = `Quoted lamp ${u}`, BUYER = `Quote buyer ${u}`, id = { up: '', down: '', other: '', shop: '', buyer: '', batch: '' };
type L = { itemId: string; qty: string; rate: string; discountPercent: string }; const Q: Record<string, string> = {};
const N = (what: string, v: unknown) => console.log(`VQ ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
const as = async <T>(browser: Browser, baseURL: string, who: string, work: (o: APIRequestContext) => Promise<T>) => { const c = await browser.newContext({ storageState: stateFor(who), baseURL }); try { return await work(c.request); } finally { await c.close(); } };
const main = (page: Page) => page.locator('#main'), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const fits = async (page: Page, what: string) => { for (const width of [1280, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); await expectAccessible(page); } await page.setViewportSize({ width: 1280, height: 800 }); };
const code = async (r: APIRequestContext, path: string, data: unknown) => { const x = await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); return x.ok() ? 'done' : ((await x.json()) as { code: string }).code; };
const lineOf = async (r: APIRequestContext, path: string, doc: string) => (await get<{ lines: { id: string }[] }>(r, `${path}/${doc}`, { id: doc })).lines[0]!.id;
const btn = (at: Page | Locator, name: string) => at.getByRole('button', { name, exact: true });
const l = (itemId: string, qty = '2', rate = '5000.00'): L => ({ itemId, qty, rate, discountPercent: '0' });
/** A quote dated three days ago and sent; entered that day too, unless `late`: then entered today. */
const quote = async (r: APIRequestContext, lines: L[], validUntil: string | null = null, late = false, send = true) => { const q0 = (await post(r, 'post', '/sales/quotes', { partyId: id.buyer, businessDate: DAY, validUntil, notes: null, lines })).id; if (send) await post(r, 'post', `/sales/quotes/${q0}/send`, { id: q0 });
  if (!late) await withDb(async (db) => { await db.query('set local session_replication_role = replica'); await db.query('update radcore.sales_quotes set created_at = $2 where id = $1', [q0, `${DAY}T12:00:00+05:30`]); await db.query('update radcore.sales_quote_lines set created_at = $2 where quote_id = $1', [q0, `${DAY}T12:00:00+05:30`]); }); return q0; };
const accept = async (r: APIRequestContext, q0: string) => (await post<{ orderId: string }>(r, 'post', `/sales/quotes/${q0}/accept`, { id: q0, businessDate: today })).orderId;
const confirm = (r: APIRequestContext, o: string) => code(r, `/sales/orders/${o}/confirm`, { id: o });
const change = (r: APIRequestContext, o: string, lines: L[]) => post(r, 'put', `/sales/orders/${o}`, { id: o, partyId: id.buyer, businessDate: today, notes: null, lines });
const press = async (page: Page) => { await btn(main(page), 'Confirm').click(); const w = page.getByRole('dialog').or(page.getByRole('alertdialog')); await btn(w, 'Confirm').click(); return w; };

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(200_000); await seedCompany(); await openYearFor(today); await openYearFor(DAY); let list = '';
  await as(browser, baseURL!, 'admin', async (r) => { await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Quoted goods ${u}` });
    for (const [k, name] of [['up', UP], ['down', DOWN], ['other', OTHER]] as const) id[k] = (await post(r, 'post', '/items', { sku: `VQ${k.toUpperCase()}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
    id.shop = (await post(r, 'post', '/stock/locations', { code: `VQ-${u}`, name: `Quote shop ${u}`, kind: 'store' })).id; id.batch = (await receiveStock([id.up, id.down, id.other].map((itemId) => ({ itemId, qty: '20', rate: '400' })), id.shop, DAY))[id.up]!;
    id.buyer = (await post(r, 'post', '/parties', { name: BUYER, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id; await post(r, 'put', `/parties/${id.buyer}/credit`, { id: id.buyer, creditDays: 30, creditLimit: '9000000.00', reason: 'E2E: terms' }); });
  const su = new pg.Pool({ connectionString: process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e', max: 1 }); try { list = await priceListFrom(su, addDays(today, -10), { [id.up]: '5000.00', [id.down]: '5000.00', [id.other]: '5000.00' }, { partyId: id.buyer }); } finally { await su.end(); }
  await as(browser, baseURL!, 'sales', async (r) => { for (const k of ['screen', 'bill', 'edit', 'more', 'less', 'twice', 'other', 'ctl']) Q[k] = await quote(r, [l(id.up)]); Q['valid'] = await quote(r, [l(id.up)], today); Q['over'] = await quote(r, [l(id.up)], addDays(today, -1)); Q['late'] = await quote(r, [l(id.up)], null, true); Q['draft'] = await quote(r, [l(id.up)], null, false, false); Q['kept'] = await quote(r, [l(id.up)], null, false, false); Q['down'] = await quote(r, [l(id.down)]); });
  // The list goes up (and down) through the product itself: a new version, approved by the Owner, in force from today.
  await as(browser, baseURL!, 'admin', async (r) => { const d = await post<Record<string, string>>(r, 'post', `/price-lists/${list}/draft`, { id: list }), v = d['draftId'] ?? d['id']!; await post(r, 'put', `/price-lists/versions/${v}/rates`, { id: v, rates: [{ itemId: id.up, rate: '6000.00' }, { itemId: id.down, rate: '4000.00' }, { itemId: id.other, rate: '6000.00' }] }); await post(r, 'post', `/price-lists/versions/${v}/approval`, { id: v });
    await as(browser, baseURL!, 'owner', async (o) => { const a = (await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/price-list', { filter: {}, limit: 100 })).items.find((p) => p.recordId === v)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/price-list/${a}`, { id: a }); await post(o, 'post', `/approvals/price-list/${a}/decision`, { id: a, decision: 'approve', versionHash }); }); });
});

test('q1 a salesperson confirms the sent quote after the rise: no approval, at the quoted price', async ({ page, request }) => {
  const plain = (await post(request, 'post', '/sales/orders', { partyId: id.buyer, businessDate: today, notes: null, lines: [l(id.up)] })).id; expect(await confirm(request, plain), 'the same price with no quote still asks').toBe('needs_override');
  await page.goto(`/sales/quotes/${Q['screen']}`); await press(page); await expect(page).toHaveURL(/\/sales\/orders\//); await expect(main(page).getByRole('heading', { level: 1 })).toContainText('SO/'); await expect(main(page)).toContainText('₹5,000.00'); await expect(main(page)).toContainText('₹10,500.00'); await fits(page, 'the order');
  expect(await confirm(request, await accept(request, Q['valid']!)), 'valid until today').toBe('done');
});
test('q2 past its valid-until date, or entered only today with an old date: it asks, and says why', async ({ page, request }) => {
  await page.goto(`/sales/quotes/${Q['over']}`); await expect(main(page)).toContainText('This quote is past its valid-until date.'); const w = await press(page); await expect(btn(w, 'Ask for an override')).toBeVisible(); N('what it says when it asks', flat(await w.innerText())); await fits(page, 'the question');
  expect(await confirm(request, await accept(request, Q['late']!))).toBe('needs_override');
});
test('q0 a plain order, and one from a quote, can each be changed by the salesperson and by an admin', async ({ request, browser, baseURL }) => {
  const put = async (r: APIRequestContext, o: string) => { const x = await r.put(`/api/sales/orders/${o}`, { data: { id: o, partyId: id.buyer, businessDate: today, notes: null, lines: [l(id.up, '1')] }, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); return x.status(); };
  const plain = (await post(request, 'post', '/sales/orders', { partyId: id.buyer, businessDate: today, notes: null, lines: [l(id.up)] })).id, quoted = await accept(request, Q['ctl']!), said = [await put(request, plain), await put(request, quoted)]; await as(browser, baseURL!, 'admin', async (r) => { said.push(await put(r, plain), await put(r, quoted)); }); N('change by sales plain/quoted, by admin plain/quoted', said); expect(said).toEqual([200, 200, 200, 200]);
});
test('q3 the order changed: a lower price or more of it asks, less of it does not, a second line or another item does', async ({ request }) => {
  const said: Record<string, string> = {}; for (const [k, lines] of [['edit', [l(id.up, '2', '4900.00')]], ['more', [l(id.up, '3')]], ['less', [l(id.up, '1')]], ['twice', [l(id.up), l(id.up)]], ['other', [l(id.other)]]] as const) { const o = await accept(request, Q[k]!); said[k] = await change(request, o, [...lines]).then(() => confirm(request, o), (e: unknown) => String(e).slice(0, 90)); } N('each change', said);
  expect(said).toEqual({ edit: 'needs_override', more: 'needs_override', less: 'done', twice: 'needs_override', other: 'needs_override' });
});
test('q2b an old draft written again after the rise asks; one only sent after it does not', async ({ request }) => {
  await post(request, 'put', `/sales/quotes/${Q['draft']}`, { id: Q['draft'], partyId: id.buyer, businessDate: DAY, validUntil: null, notes: null, lines: [l(id.up)] }); for (const k of ['draft', 'kept']) await post(request, 'post', `/sales/quotes/${Q[k]}/send`, { id: Q[k] });
  expect(await confirm(request, await accept(request, Q['draft']!)), 'rewritten').toBe('needs_override'); expect(await confirm(request, await accept(request, Q['kept']!)), 'only sent').toBe('done');
});
test('q4 a list that went down: the quoted price stands above it and nothing is asked', async ({ request }) => { expect(await confirm(request, await accept(request, Q['down']!))).toBe('done'); });
test('q5 the honoured order is delivered and billed at the quoted price, still with no approval', async ({ request, browser, baseURL }) => {
  const o = await accept(request, Q['bill']!); expect(await confirm(request, o)).toBe('done');
  await as(browser, baseURL!, 'admin', async (r) => { const d = (await post(r, 'post', '/sales/deliveries', { orderId: o, locationId: id.shop, businessDate: today, notes: null, lines: [{ orderLineId: await lineOf(r, '/sales/orders', o), qty: '2', batches: [{ batchId: id.batch, qty: '2' }], serials: [] }] })).id; await post(r, 'post', `/sales/deliveries/${d}/post`, { id: d });
    const i = (await post(r, 'post', '/sales/invoices', { partyId: id.buyer, businessDate: today, notes: null, lines: [{ deliveryLineId: await lineOf(r, '/sales/deliveries', d), qty: '2' }] })).id; expect(await code(r, `/sales/invoices/${i}/post`, { id: i })).toBe('done'); const x = await get<{ number: string; total: string }>(r, `/sales/invoices/${i}`, { id: i }); N('its invoice', x.total); expect(x.total).toBe('10500.00'); });
});
