// Test round only, never merged (RAD-278, #1077: D-101, D-103, D-102, D-095): an order's lines can change beside a booking or after a cancelled delivery; no cost reason without cost access. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [403, 409, 422] });
test.describe.configure({ mode: 'default', timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), DEALER = `Keep dealer ${u}`, SHOP = `Keep shop ${u}`, SERIAL = `SMK${u}`;
const NAME = { bike: `Keep scooter ${u}`, part: `Keep part ${u}`, extra: `Keep extra ${u}`, dear: `Keep dear ${u}`, blank: `Keep blank ${u}` }; type K = keyof typeof NAME;
const id = {} as Record<K, string>, at = { shop: '', party: '', other: '', bank: '' }; let batch: Record<string, string> = {}, seller: APIRequestContext, sellerCookies: Parameters<typeof changePerson>[1];
const N = (what: string, v: unknown) => console.log(`VK ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const raw = (r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await raw(r, method, path, data); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
type Order = { status: string; number: string; lines: { id: string; itemId: string; qty: string; rate: string }[] };
const read = (r: APIRequestContext, o: string) => get<Order>(r, `/sales/orders/${o}`, { id: o });
const row = (k: K, qty = '1', rate = '1000.00') => ({ itemId: id[k], qty, rate, discountPercent: '0' });
const make = async (r: APIRequestContext, lines: ReturnType<typeof row>[], confirm = true) => { const o = (await post(r, 'post', '/sales/orders', { partyId: at.party, businessDate: today, notes: null, lines })).id; if (confirm) await post(r, 'post', `/sales/orders/${o}/confirm`, { id: o }); return o; };
const book = (r: APIRequestContext, orderLineId: string) => post(r, 'post', '/sales/bookings', { orderLineId, serialNo: SERIAL, advance: { amount: '500.00', accountId: at.bank, businessDate: today } });
const draftDelivery = (r: APIRequestContext, orderId: string, orderLineId: string, k: K, qty: string, serials: string[] = []) => post(r, 'post', '/sales/deliveries', { orderId, locationId: at.shop, businessDate: today, notes: null, lines: [{ orderLineId, qty, batches: [{ batchId: batch[id[k]]!, qty }], serials }] });
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), r = admin.request, o = owner.request;
  try {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Keep goods ${u}` });
    for (const k of Object.keys(NAME) as K[]) id[k] = (await post(r, 'post', '/items', { sku: `VK${k.toUpperCase()}-${u}`, name: NAME[k], categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: k === 'bike', hasChassis: k === 'bike', purchasePrice: k === 'blank' ? null : k === 'dear' ? '1234.56' : '500' })).id;
    at.shop = (await post(r, 'post', '/stock/locations', { code: `VK-${u}`, name: SHOP, kind: 'store' })).id;
    batch = await receiveStock([{ itemId: id.bike, qty: '1', rate: '500', units: [{ serialNo: SERIAL, chassisNo: `MK${u}` }] }, { itemId: id.part, qty: '20', rate: '500' }, { itemId: id.dear, qty: '5', rate: '1234.56' }], at.shop, today);
    for (const [k, name] of [['party', DEALER], ['other', `Keep other ${u}`]] as const) { at[k] = (await post(r, 'post', '/parties', { name, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id; await post(r, 'put', `/parties/${at[k]}/credit`, { id: at[k], creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' }); }
    const list = await post<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Keep list ${u}`, taxInclusive: false }); await post(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: Object.values(id).map((itemId) => ({ itemId, rate: '1000.00' })) }); await post(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const ask = (await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/price-list', { filter: {}, limit: 100 })).items.find((p) => p.recordId === list.draftId)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/price-list/${ask}`, { id: ask });
    await post(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); await post(o, 'put', `/sales/party-price-lists/${at.party}`, { partyId: at.party, priceListId: list.id, reason: 'E2E: price list' });
    at.bank = (await get<{ items: { id: string; name: string; cash: boolean }[] }>(r, '/money-accounts', {})).items.find((a) => !a.cash)!.id;
  } finally { await admin.close(); await owner.close(); }
  await seedRole('vk_seller', 'E2E seller, no cost', ['session:read', 'items:read', 'stock:read', 'prices:read', 'parties:read', 'company:read', 'money_accounts:read', 'locations:read', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write']);
  seller = await apiSignIn(baseURL!, (await seedPerson('vk_seller')).email); sellerCookies = (await seller.storageState()).cookies;
});
test.afterAll(async () => { await seller?.dispose(); });
const main = (page: Page) => page.locator('#main'), line = (page: Page, n: number) => page.getByRole('group', { name: `Line ${n}`, exact: true }), save = (page: Page) => page.getByRole('button', { name: 'Save the order' });
const open = async (page: Page, o: string, first: K) => { await page.goto(`/sales/orders/${o}/edit`); await expect(line(page, 1).getByRole('combobox', { name: /^Item/ })).toHaveValue(NAME[first]); };
const landed = (page: Page, o: string) => expect(page).toHaveURL(new RegExp(`/sales/orders/${o}$`)), stays = async (page: Page, words: string | RegExp) => { await expect(main(page).getByText(words).filter({ visible: true }).first()).toBeVisible(); await expect(page).toHaveURL(/\/edit$/); N('refused, says', await main(page).getByRole('alert').allInnerTexts()); };
const pick = async (page: Page, n: number, k: K) => { const c = line(page, n).getByRole('combobox', { name: /^Item/ }); await c.fill(NAME[k]); await page.getByRole('listbox').getByRole('option', { name: NAME[k] }).first().click(); };
const fits = async (page: Page, what: string) => { for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };

test('k1 an order with a booking takes other changes; the booked line stays and is still delivered', async ({ page, request }) => {
  const o = await make(request, [row('bike'), row('part', '2')]), before = await read(request, o), bike = before.lines[0]!.id, part = before.lines[1]!.id, booking = (await book(request, bike)).id;
  await open(page, o, 'bike'); await line(page, 2).getByLabel('Quantity').fill('3'); await page.getByRole('button', { name: 'Add a line' }).click(); await pick(page, 3, 'extra'); await expect(line(page, 3).getByLabel('Rate')).toHaveValue(/^1000/); await save(page).click(); await landed(page, o);
  const after = await read(request, o); expect(after.lines.map((l) => [l.itemId, Number(l.qty)])).toEqual([[id.bike, 1], [id.part, 3], [id.extra, 1]]); expect(after.lines.slice(0, 2).map((l) => l.id)).toEqual([bike, part]);
  await open(page, o, 'bike'); await line(page, 1).getByLabel('Rate').fill('1100'); await save(page).click(); await stays(page, /its line stays as it is/); await expect(line(page, 1).getByLabel('Rate')).toHaveValue('1100'); await fits(page, 'refused');
  await open(page, o, 'bike'); await page.getByRole('button', { name: 'Remove line 1' }).click(); await save(page).click(); await stays(page, /its line stays as it is/); expect((await read(request, o)).lines).toEqual(after.lines);
  await open(page, o, 'bike'); await page.getByRole('button', { name: 'Remove line 2' }).click(); await save(page).click(); await landed(page, o); expect((await read(request, o)).lines.map((l) => l.id)).toEqual([bike, after.lines[2]!.id]);
  const d = (await draftDelivery(request, o, bike, 'bike', '1', [SERIAL])).id; await post(request, 'post', `/sales/deliveries/${d}/post`, { id: d }); expect((await get<{ status: string; orderLineId: string }>(request, `/sales/bookings/${booking}`, { id: booking }))).toMatchObject({ status: 'delivered', orderLineId: bike });
  // dev's #1105: the advance goes on the invoice as it posts, on the order whose other lines were changed.
  const lines = (await get<{ lines: { id: string; qty: string }[] }>(request, `/sales/deliveries/${d}`, { id: d })).lines, { id: inv } = await post(request, 'post', '/sales/invoices', { partyId: at.party, businessDate: today, notes: null, shipTo: null, lines: lines.map((x) => ({ deliveryLineId: x.id, qty: x.qty })) });
  const left = async () => Number((await get<{ advance: { left: string } }>(request, `/sales/bookings/${booking}`, { id: booking })).advance.left); expect(await left()).toBe(500); await post(request, 'post', `/sales/invoices/${inv}/post`, { id: inv }); expect(await left()).toBe(0); await page.goto(`/sales/invoices/${inv}`); await expect(main(page)).toContainText('Amount due₹550.00'); N('the invoice', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 500));
});
test('k2 a draft or posted delivery fixes the lines; a cancelled one doesn’t, but its item stays', async ({ page, request }) => {
  const o = await make(request, [row('part', '4')]), l = (await read(request, o)).lines[0]!.id, d = (await draftDelivery(request, o, l, 'part', '1')).id, fixed = async () => { await open(page, o, 'part'); await line(page, 1).getByLabel('Quantity').fill('5'); await save(page).click(); await stays(page, 'This order has a delivery, so it can’t be cancelled or have its lines changed.'); };
  await fixed(); await post(request, 'post', `/sales/deliveries/${d}/post`, { id: d }); await fixed(); await post(request, 'post', `/sales/deliveries/${d}/cancel`, { id: d, businessDate: today, reason: 'E2E: wrong customer' });
  await open(page, o, 'part'); await line(page, 1).getByLabel('Quantity').fill('6'); await line(page, 1).getByLabel('Rate').fill('1050'); await save(page).click(); await landed(page, o); const now = (await read(request, o)).lines; expect(now.map((x) => [x.id, Number(x.qty), Number(x.rate)])).toEqual([[l, 6, 1050]]);
  await open(page, o, 'part'); await pick(page, 1, 'extra'); await line(page, 1).getByLabel('Rate').fill('1000'); await save(page).click(); await stays(page, /was on a booking or a delivery that was cancelled/); expect((await read(request, o)).lines).toEqual(now);
  const again = (await draftDelivery(request, o, l, 'part', '6')).id; await post(request, 'post', `/sales/deliveries/${again}/post`, { id: again });
});
test('k3 a confirmed order says its customer and date, a draft asks; the server keeps them', async ({ page, request }) => {
  const draft = await make(request, [row('part')], false), o = await make(request, [row('part')]); await open(page, draft, 'part'); await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveValue(DEALER); await expect(page.getByLabel('Date', { exact: true })).toBeVisible();
  await open(page, o, 'part'); const said = main(page).getByText(/A confirmed order keeps its customer and date\./); await expect(said).toBeVisible(); N('says', await said.innerText()); await expect(said).toContainText(`Customer ${DEALER}, dated `); await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveCount(0); await expect(page.getByLabel('Date', { exact: true })).toHaveCount(0); await fits(page, 'confirmed edit');
  await page.getByLabel('Notes', { exact: true }).fill('only a note'); await save(page).click(); await landed(page, o); await expect(main(page)).toContainText('only a note');
  const res = await raw(request, 'put', `/sales/orders/${o}`, { id: o, partyId: at.other, businessDate: today, notes: null, lines: [row('part')] }), body = (await res.json()) as { code: string; message: string }; N('another customer', [res.status(), body]); expect(body.code).toBe('party_fixed');
});
test.describe('cost', () => {
  test('k4 a seller without cost access is told approval is needed, not that it’s the cost', async ({ page, request, browser, baseURL }) => {
    const bodies: string[] = [], waiting: Promise<void>[] = []; page.on('response', (x) => { if (x.url().includes('/api/')) waiting.push(x.text().then((b) => { bodies.push(b); }, () => undefined)); });
    await changePerson(page, sellerCookies); let last = '';
    for (const k of ['dear', 'blank'] as const) {
      last = await make(seller, [row(k)], false); await page.goto(`/sales/orders/${last}`); await page.getByRole('button', { name: 'Confirm', exact: true }).click(); const d = page.getByRole('dialog'); await d.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(d.getByRole('button', { name: 'Ask for an override' })).toBeVisible();
      const text = (await d.innerText()).replace(/\s+/g, ' '); N(`${k}, the seller reads`, text); expect(text).toContain('needs someone else to approve'); expect(text).not.toMatch(/cost|1,?234/i); await expectAccessible(page); if (k === 'dear') await d.getByRole('button', { name: 'Ask for an override' }).click(); else await page.keyboard.press('Escape'); await expect(d).toHaveCount(0);
      if (k === 'dear') { const o = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), p = await o.newPage(); try { await p.goto('/approvals'); await p.getByRole('table', { name: 'Order overrides to decide' }).getByRole('row').filter({ hasText: DEALER }).first().getByRole('button', { name: /^Review/ }).click(); await expect(p.locator('.approvals-panel')).toContainText('A line is priced below the item’s cost'); } finally { await o.close(); } }
    }
    await Promise.all(waiting); expect(bodies.length).toBeGreaterThan(3); expect(bodies.filter((b) => /below_cost|cost_unknown|1234\.56/.test(b))).toEqual([]);
    const mine = await make(request, [row('dear')], false), res = await raw(request, 'post', `/sales/orders/${mine}/confirm`, { id: mine }), b = (await res.json()) as { code: string; issues?: { code: string }[] }; N('someone with cost access', b); expect(b.code).toBe('needs_override'); expect(JSON.stringify(b)).toContain('below_cost');
  });
  test('k5 the quick bill’s preview says the same', async ({ page }) => {
    const bodies: string[] = [], waiting: Promise<void>[] = []; page.on('response', (x) => { if (x.url().includes('/quick-bills/preview')) waiting.push(x.text().then((b) => { bodies.push(b); }, () => undefined)); });
    const fill = async () => { await page.goto('/sales/quick-bill'); const leave = page.getByLabel('Goods leave from'); await expect.poll(() => leave.locator('option').filter({ hasText: SHOP }).count()).toBe(1); await leave.selectOption({ label: SHOP }); const s = page.getByRole('searchbox', { name: 'Search or scan' }); await s.fill(`VKDEAR-${u}`); await s.press('Enter'); const g = page.getByRole('group', { name: NAME.dear }); await expect(g).toBeVisible(); await g.getByLabel('Rate').fill('1000'); };
    const named = async () => { const c = page.getByRole('combobox', { name: 'Named customer' }); if (!await c.isVisible()) await page.getByRole('radio', { name: /Named customer/ }).or(page.getByRole('button', { name: /Named customer/ })).first().click(); await c.fill(DEALER); await page.getByRole('listbox').getByRole('option', { name: DEALER }).first().click(); };
    await changePerson(page, sellerCookies); await fill(); await page.waitForTimeout(2500); await Promise.all(waiting); N('the Counter customer', [bodies.map((x) => (JSON.parse(x) as { issues?: string[] }).issues), await main(page).getByRole('region').allInnerTexts()]); await named(); await expect(main(page).getByText('The prices on it need approval').first()).toBeVisible(); await expect(main(page)).not.toContainText(/below the item’s cost|no cost to check/); await Promise.all(waiting); N('preview answers', bodies.map((b) => (JSON.parse(b) as { issues?: string[] }).issues)); expect(bodies.length).toBeGreaterThan(0); expect(bodies.filter((b) => /below_cost|cost_unknown/.test(b))).toEqual([]);
  });
});
