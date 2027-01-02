// Test round only, never merged (RAD-277, #1012): Approvals → Review shows the lines being approved, for nine kinds. Made-up data.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedCompany, seedPerson, seedReadyFile, seedRole, seedSetting, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

// 403: an approver who may not read the document, or the accounts a counter refund is paid from.
test.use({ actionTimeout: 15_000, expectedStatuses: [403] });
test.describe.configure({ mode: 'default', timeout: 300_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const N = (what: string, v: unknown) => console.log(`VL ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const MAKER = `Lines maker ${u}`, CANNOT = 'You can’t see this document’s lines.';
type Cookies = Parameters<typeof changePerson>[1];
type Row = Record<string, unknown> & { name?: string; sku?: string; qty: string; value?: string | null };
const KINDS = [
  { key: 'order', table: 'Order overrides to decide', get: '/sales/orders' }, { key: 'delivery', table: 'Delivery overrides to decide', get: '/sales/deliveries' },
  { key: 'invoice', table: 'Invoice overrides to decide', get: '/sales/invoices' }, { key: 'credit', table: 'Credit notes to approve', get: '/sales/credit-notes' },
  { key: 'po', table: 'Purchase orders to approve', get: '/purchasing/orders' }, { key: 'bill', table: 'Purchase bills to approve', get: '/purchasing/bills' },
  { key: 'transfer', table: 'Stock transfers to approve', get: '/stock/transfers' }, { key: 'count', table: 'Stock counts to approve', get: '/stock/counts' },
  { key: 'adjustment', table: 'Stock adjustments to approve', get: '/stock/adjustments' }] as const;
type Key = (typeof KINDS)[number]['key'];
const ids = {} as Record<Key, string>;
let r: APIRequestContext, full: APIRequestContext, who: Record<'full' | 'blind' | 'noread', Cookies>, partyId = '', item = {} as Record<'a' | 'b' | 'c' | 'd', string>;

async function api<T = { id: string }>(on: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await on.get(`/api${path}`) : await on[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T;
}
const one = <T,>(on: APIRequestContext, path: string, id: string) => api<T>(on, 'get', `${path}/${id}?input=${enc({ id })}`);
const linesOf = async (path: string, id: string) => (await one<{ lines: { id: string }[] }>(r, path, id)).lines.map((l) => l.id);
const sold = (itemId: string, qty: string, rate: string) => ({ itemId, qty, rate, discountPercent: '0' });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await seedCompany(); await openYearFor(today); await seedSetting('stock.franchisee_transfer_approval', true);
  const yes = ['session:read', 'sales:override', 'credit_notes:approve', 'purchasing:approve', 'bills:approve', 'stock:approve'], read = ['sales:read', 'purchasing:read', 'stock:read'];
  await seedRole('vl_full', 'E2E lines all', [...yes, ...read, 'cost:read', 'prices:read']); await seedRole('vl_blind', 'E2E lines no cost', [...yes, ...read]); await seedRole('vl_noread', 'E2E lines no read', [...yes, 'cost:read']);
  // The approvers first: an account made after a request can't decide it.
  full = await apiSignIn(baseURL!, (await seedPerson('vl_full')).email);
  const blind = await apiSignIn(baseURL!, (await seedPerson('vl_blind')).email), noread = await apiSignIn(baseURL!, (await seedPerson('vl_noread')).email);
  who = { full: (await full.storageState()).cookies, blind: (await blind.storageState()).cookies, noread: (await noread.storageState()).cookies }; await blind.dispose(); await noread.dispose();
  r = await apiSignIn(baseURL!, (await seedPerson('admin', { name: MAKER })).email);
  const c = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), o = c.request;
  const hsn = `95${String(randomInt(0, 1_000_000)).padStart(6, '0')}`; await api(r, 'put', '/gst/rates', { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await api(r, 'post', '/item-categories', { name: `Lines goods ${u}` });
  for (const [k, cost] of [['a', '777.77'], ['b', '333.33'], ['c', '55.55'], ['d', '611.11']] as const) item[k] = (await api(r, 'post', '/items', { sku: `VL${k.toUpperCase()}-${u}`, name: `Lines part ${k.toUpperCase()} ${u}`, categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: cost })).id;
  const place = async (code: string, kind: string) => (await api(r, 'post', '/stock/locations', { code: `${code}-${u}`, name: `Lines ${kind} ${u}`, kind })).id;
  const store = await place('VS', 'store'), away = await place('VF', 'franchisee'), rejects = await place('VR', 'rejected');
  const batch = await receiveStock([{ itemId: item.a, qty: '50', rate: '777.77' }, { itemId: item.b, qty: '50', rate: '333.33' }], store, today);
  const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Lines list ${u}`, taxInclusive: false });
  await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: item.a, rate: '1000.00' }, { itemId: item.b, rate: '400.00' }] }); await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const ask = (await api<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === list.draftId)!.id;
  const { versionHash } = await one<{ versionHash: string }>(o, '/approvals/price-list', ask); await api(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash });
  const address = { addressLine1: '1 Test Road', addressLine2: null, city: 'Testville', pincode: '411001', stateCode: '27', pan: null, composition: false, phone: null, email: null };
  partyId = (await api(r, 'post', '/parties', { ...address, name: `Lines customer ${u}`, kinds: ['customer', 'dealer'], gstin: null })).id;
  const credit = (creditLimit: string) => api(r, 'put', `/parties/${partyId}/credit`, { id: partyId, creditDays: 30, creditLimit, reason: 'E2E: terms' });
  await credit('1000000.00'); await api(o, 'put', `/sales/party-price-lists/${partyId}`, { partyId, priceListId: list.id, reason: 'E2E: price list' });

  // Three deliveries of one order, while there is credit: one billed and credited, one to bill, one still a draft.
  const { id: base } = await api(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: [sold(item.a, '9', '1000'), sold(item.b, '9', '400')] }); await api(r, 'post', `/sales/orders/${base}/confirm`, { id: base });
  const ordered = await linesOf('/sales/orders', base);
  const deliver = async (qty: string) => (await api(r, 'post', '/sales/deliveries', { orderId: base, locationId: store, businessDate: today, notes: null, lines: [item.a, item.b].map((i, n) => ({ orderLineId: ordered[n], qty, batches: [{ batchId: batch[i]!, qty }], serials: [] })) })).id;
  const first = await deliver('2'), second = await deliver('3'); for (const id of [first, second]) await api(r, 'post', `/sales/deliveries/${id}/post`, { id });
  const bill = async (delivery: string, more: object) => (await api(r, 'post', '/sales/invoices', { partyId, businessDate: today, notes: null, shipTo: null, lines: (await linesOf('/sales/deliveries', delivery)).map((deliveryLineId, n) => ({ deliveryLineId, qty: n === 0 && delivery === first ? '2' : delivery === first ? '2' : '3', ...(n === 0 ? more : {}) })) })).id;
  const billed = await bill(first, {}); await api(r, 'post', `/sales/invoices/${billed}/post`, { id: billed });
  ids.credit = (await api(r, 'post', '/sales/credit-notes', { invoiceId: billed, kind: 'value', businessDate: today, locationId: null, reason: 'E2E: late', refund: null, lines: [{ invoiceLineId: (await linesOf('/sales/invoices', billed))[0], taxable: '100.00' }] })).id; await api(r, 'post', `/sales/credit-notes/${ids.credit}/approval`, { id: ids.credit });
  ids.delivery = await deliver('4'); ids.invoice = await bill(second, { rate: '500', discountPercent: '0' });
  ids.order = (await api(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: [sold(item.b, '1', '400'), sold(item.a, '2', '500'), sold(item.c, '3', '60')] })).id;
  await credit('0.00'); for (const [path, id] of [['orders', ids.order], ['deliveries', ids.delivery], ['invoices', ids.invoice]] as const) await api(r, 'post', `/sales/${path}/${id}/override`, { id });

  const g = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}A1Z`, gstin = `${g}${gstinCheckChar(g)}`;
  const { id: supplierId } = await api(r, 'post', '/parties', { ...address, name: `Lines supplier ${u}`, kinds: ['supplier'], gstin });
  const buy = async (qty: string, rate: string) => { const { id } = await api(r, 'post', '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: item.d, qty, rate }] }); return { id, ...(await api<{ approvalId: string | null; versionHash: string | null }>(r, 'post', `/purchasing/orders/${id}/place`, {})) }; };
  const big = await buy('500', '12345'); expect(big.approvalId, 'the big order waits').not.toBeNull(); ids.po = big.id;
  const small = await buy('2', '700'); if (small.approvalId !== null) await api(o, 'post', `/approvals/purchase-order/${small.approvalId}/decision`, { decision: 'approve', versionHash: small.versionHash });
  const [poLineId] = await linesOf('/purchasing/orders', small.id), { id: got } = await api(r, 'post', '/purchasing/receipts', { orderId: small.id, businessDate: today, locationId: store, rejectsLocationId: rejects, supplierRef: null, notes: null, lines: [{ orderLineId: poLineId, received: '2' }] });
  const [receiptLineId] = await linesOf('/purchasing/receipts', got); await api(r, 'post', `/purchasing/receipts/${got}/post`, { lines: [{ lineId: receiptLineId, batches: [{ batchNo: null, accepted: '2', rejected: '0' }], rejectReason: null, serials: [] }] });
  ids.bill = (await api(r, 'post', '/purchasing/bills', { supplierId, businessDate: today, supplierInvoiceNumber: `VL-${u}`, supplierInvoiceDate: today, supplierGstin: gstin, statedTotal: '2242.00', fileId: await seedReadyFile('purchase_bill'), notes: null,
    lines: [{ kind: 'goods', poLineId, receiptLineId, qty: '2', rate: '900' }, { kind: 'charge', charge: 'freight', description: `Lorry ${u}`, hsn, amount: '100.00' }] })).id;
  expect((await api<{ status: string }>(r, 'post', `/purchasing/bills/${ids.bill}/post`, {})).status).toBe('pending_approval');

  const out = (i: string, qty: string) => ({ itemId: i, qty, batches: [{ batchId: batch[i]!, qty }], serials: [] });
  ids.transfer = (await api(r, 'post', '/stock/transfers', { fromId: store, toId: away, businessDate: today, reason: 'E2E: to the franchisee', lines: [out(item.a, '3'), out(item.b, '1')] })).id;
  ids.count = (await api(r, 'post', '/stock/counts', { locationId: store, countedAt: new Date().toISOString(), businessDate: today, reason: 'E2E: count', lines: [{ itemId: item.a, batchId: batch[item.a]!, qty: '40', serials: [] }, { itemId: item.b, batchId: batch[item.b]!, qty: '46', serials: [] }] })).id;
  ids.adjustment = (await api(r, 'post', '/stock/adjustments', { locationId: store, businessDate: today, reason: 'E2E: damaged', lines: [{ ...out(item.a, '2'), direction: 'out', condition: null }, { ...out(item.b, '1'), direction: 'in', condition: null }] })).id;
  for (const p of ['count', 'adjustment'] as const) await api(r, 'post', `/stock/${p}s/${ids[p]}/approval`, { id: ids[p] });
  await c.close();
});
test.afterAll(async () => { await r?.dispose(); await full?.dispose(); });

const main = (page: Page) => page.locator('#main'), panel = (page: Page) => page.locator('.approvals-panel');
const row = (page: Page, table: string) => page.getByRole('table', { name: table }).getByRole('row').filter({ hasText: MAKER });
const arrive = async (page: Page, as: keyof typeof who) => { await changePerson(page, who[as]); await page.setViewportSize({ width: 1366, height: 768 }); await page.goto('/approvals'); await expect(row(page, KINDS[0].table).first()).toBeVisible(); };
const review = async (page: Page, table: string) => { await row(page, table).getByRole('button', { name: /^Review/ }).click(); await expect(panel(page)).toBeVisible(); await expect(panel(page).getByText('Loading…')).toHaveCount(0); };
const lines = (on: Locator) => on.getByRole('table', { name: 'Lines', exact: true });
/** The lines as read: each row by its column's name; a cell of several reasons is split by " | ". */
const cells = async (on: Locator) => { await expect(lines(on)).toBeVisible(); return lines(on).evaluate((t) => {
  const clean = (e: Element) => { const parts = [...e.querySelectorAll('div')].filter((d) => d.querySelector('div') === null); return (parts.length > 0 ? parts.map((d) => d.textContent!) : [e.textContent!]).map((s) => s.replace(/[\u00a0\s]+/g, ' ').replace(/\u2060/g, '').trim()).join(' | '); };
  const heads = [...t.querySelectorAll('thead th')].map(clean); return [...t.querySelectorAll('tbody tr')].map((tr) => Object.fromEntries([...tr.children].map((c, i) => [heads[i]!, clean(c)]))); }); };
const n = (x: string) => String(Number(x)), part = (k: string) => `Lines part ${k} ${u} (VL${k}-${u})`;
const P = { low: 'A line is priced below the item’s cost', none: 'An item has no price on the customer’s price list to check its discount against', disc: 'A line’s discount is more than its sender’s limit', over: 'This takes the customer over their credit limit' };

test('l1 every kind shows the document’s own lines, to someone who may see it all; keyboard, light and dark, 320 to 1366', async ({ page }) => {
  const refused: string[] = []; page.on('response', (x) => { if (x.status() === 403) refused.push(new URL(x.url()).pathname); });
  await arrive(page, 'full'); const seen = {} as Record<Key, Record<string, string>[]>;
  for (const k of KINDS) {
    const b = row(page, k.table).getByRole('button', { name: /^Review/ }); await b.focus(); await page.keyboard.press('Enter'); await expect(panel(page)).toBeFocused(); seen[k.key] = await cells(panel(page)); N(k.key, seen[k.key]);
    const doc = await one<{ lines: Row[] }>(full, k.get, ids[k.key]); expect(seen[k.key], k.key).toHaveLength(doc.lines.length);
    if (k.key === 'transfer' || k.key === 'count' || k.key === 'adjustment') { for (const l of seen[k.key]) expect(l).not.toHaveProperty('Value'); }
    if (k.key === 'count') expect(seen.count.map((l) => [l['Found'], l['In the books'], l['Difference']])).toEqual(doc.lines.map((l) => [l['found'], l['book'], l['difference']].map((x) => n(x as string))));
  }
  expect(seen.order.map((l) => [l['Item'], l['Quantity'], l['Rate'], l['Discount %']])).toEqual([[part('B'), '1', '400.00', '0'], [part('A'), '2', '500.00', '0'], [part('C'), '3', '60.00', '0']]);
  expect(seen.order.map((l) => l['Why it needs approval'])).toEqual(['', `${P.low} | ${P.disc} | List price 1000.00`, P.none]);
  expect(seen.delivery).toEqual([{ Item: part('A'), Quantity: '4' }, { Item: part('B'), Quantity: '4' }]);
  expect(seen.invoice.map((l) => [l['Item'], l['Quantity'], l['Rate']])).toEqual([[part('A'), '3', '500.00'], [part('B'), '3', '400.00']]); expect(seen.invoice[0]!['Why it needs approval']).toContain(`${P.low} | ${P.disc}`); expect(seen.invoice[1]!['Why it needs approval']).toBe('');
  expect(seen.credit).toEqual([{ Item: part('A'), Quantity: '', 'Line total': '₹118.00' }]);
  expect(seen.po).toEqual([{ Item: part('D'), Quantity: '500', Rate: '12345.00', 'Line total': '₹72,83,550.00' }]);
  expect(seen.bill).toEqual([{ Item: part('D'), Quantity: '2', Rate: '900.00', 'Line total': '₹2,124.00' }, { Item: `Lorry ${u}`, Quantity: '', Rate: '', 'Line total': '₹118.00' }]);
  expect(seen.transfer.map((l) => [l['Item'], l['Quantity']])).toEqual([[part('A'), '3'], [part('B'), '1']]);
  expect(seen.adjustment.map((l) => [l['Item'], l['In or out'], l['Quantity']])).toEqual([[part('A'), 'Out: damaged or lost', '2'], [part('B'), 'In: found', '1']]);
  // What is wrong with the whole sale stays under the lines, and only that.
  for (const k of ['order', 'delivery', 'invoice'] as const) { await review(page, KINDS.find((x) => x.key === k)!.table); await expect(panel(page).getByRole('region', { name: 'What the checks found' }).getByRole('listitem')).toHaveText([P.over]); }
  N('refused reads', [...new Set(refused)]);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((v) => { localStorage.setItem('radcore-theme', v); }, theme); await page.reload(); if (theme === 'dark') await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    for (const k of KINDS) { await review(page, k.table); await expect(lines(panel(page))).toBeVisible();
      for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 768 }); await expect.poll(() => page.evaluate(() => { const p = document.querySelector('.approvals-panel')!, t = p.querySelector('.kit-table-scroll')!; return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, panel: p.scrollWidth - p.clientWidth, lines: t.scrollWidth - t.clientWidth }; }), `${k.key} ${theme} ${width}`).toEqual({ page: 0, panel: 0, lines: 0 }); if (width === 1366 || width === 320) await expectAccessible(page); }
      await page.setViewportSize({ width: 1366, height: 768 }); }
  }
});
test('l2 an approver without cost:read sees the lines and no cost, on the page or in any answer', async ({ page }) => {
  const answers: { path: string; body: string }[] = [], waiting: Promise<void>[] = []; page.on('response', (x) => { if (x.url().includes('/api/')) waiting.push(x.text().then((body) => { answers.push({ path: new URL(x.url()).pathname, body }); }, () => undefined)); });
  // What it must never see: each item's cost, the purchase prices, and every value the server gives someone who may see it.
  const values = (await Promise.all((['transfer', 'count', 'adjustment'] as const).map(async (k) => (await one<{ lines: Row[] }>(full, KINDS.find((x) => x.key === k)!.get, ids[k])).lines.map((l) => l.value)))).flat().filter((v): v is string => typeof v === 'string' && Number(v) !== 0).map((v) => v.replace('-', ''));
  const secret = ['777.77', '333.33', '55.55', '611.11', '12345.00', '7283550.00', '6172500.00', '2124.00', ...values]; N('kept from this person', secret);
  await arrive(page, 'blind'); const text = async (what: string) => { const said = (await main(page).textContent())!.replace(/,/g, ''); for (const s of secret) expect(said, `${what} shows ${s}`).not.toContain(s); };
  await text('the queue');
  for (const k of KINDS) {
    if (k.key === 'po' || k.key === 'bill') { await expect(row(page, k.table).getByRole('button')).toHaveCount(0); await expect(row(page, k.table).getByRole('link', { name: /^Open/ })).toBeVisible(); continue; }
    await review(page, k.table); const l = await cells(panel(page)); N(`${k.key} without cost`, l); await text(k.key); await expect(panel(page)).not.toContainText('List price');
    if (k.key === 'order') expect(l[1]!['Why it needs approval']).toContain(P.low);
  }
  await page.setViewportSize({ width: 320, height: 768 }); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await expectAccessible(page);
  await Promise.all(waiting); N('answers read', [...new Set(answers.map((a) => a.path.replace(/[0-9a-f-]{36}/g, ':id')))]); expect(answers.length).toBeGreaterThan(8);
  expect([...new Set(answers.filter((a) => /"listRate":"/.test(a.body)).map((a) => a.path.replace(/[0-9a-f-]{36}/g, ':id')))], 'answers with a list price').toEqual([]);
  expect(answers.flatMap((a) => secret.filter((s) => a.body.includes(`"${s}`)).map((s) => `${a.path}: ${s}`))).toEqual([]);
});
test('l3 an approver who may not read the documents is told so, and sees nothing of them', async ({ page }) => {
  await arrive(page, 'noread');
  for (const k of KINDS) {
    await review(page, k.table); await expect(panel(page).getByText(CANNOT, { exact: true })).toBeVisible(); await expect(lines(panel(page))).toHaveCount(0); const said = await panel(page).innerText(); N(`${k.key} unread`, said.replace(/\s+/g, ' ')); for (const w of ['Lines part', 'Lines customer', 'Lines supplier']) expect(said, k.key).not.toContain(w);
    N(`${k.key}: offered`, await panel(page).getByRole('button').allInnerTexts());
    if (k.key === 'order') await expect(panel(page).getByRole('region', { name: 'What the checks found' }).getByRole('listitem')).toHaveText([P.over, P.low, P.disc, P.none]);
  }
  await page.setViewportSize({ width: 320, height: 768 }); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await expectAccessible(page);
});
test('l4 each kind’s own approvals page shows the same lines', async ({ page }) => {
  await changePerson(page, who.full);
  for (const [path, names] of [['/sales/approvals', ['Lines part A']], ['/stock/approvals', ['Lines part A']], ['/purchases/approvals', ['Lines part D']], ['/purchases/bills/approvals', ['Lines part D']]] as const) {
    await page.goto(path); await main(page).getByRole('row').filter({ hasText: MAKER }).first().getByRole('button', { name: /Review/ }).click(); await expect(lines(main(page))).toContainText(names[0]); N(path, await cells(main(page))); await expectAccessible(page);
  }
});
test('l5 an order changed after it was asked: no reason is put beside a line it may not belong to', async ({ page }) => {
  const { id } = await api(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: [sold(item.b, '1', '400'), sold(item.a, '7', '500')] }); await api(r, 'post', `/sales/orders/${id}/override`, { id });
  await api(r, 'put', `/sales/orders/${id}`, { id, partyId, businessDate: today, notes: null, lines: [sold(item.a, '7', '1000'), sold(item.b, '1', '400')] });
  await changePerson(page, who.full); await page.goto('/approvals'); await expect(row(page, KINDS[1].table)).toBeVisible(); const all = row(page, KINDS[0].table), left = await all.count(); N('order requests after the change', left);
  if (left < 2) return;
  await all.last().getByRole('button', { name: /^Review/ }).click(); await expect(panel(page).getByRole('alert')).toContainText('changed after it was sent'); const l = await cells(panel(page)); N('changed', l); expect(l[0]).not.toHaveProperty('Why it needs approval');
  await expect(panel(page).getByRole('region', { name: 'What the checks found' }).getByRole('listitem')).toHaveText([P.over]); await expect(panel(page).getByRole('button', { name: 'Approve' })).toHaveCount(0);
});
test('l6 an invoice override shows its reasons at the line, and no list price', async ({ page }) => {
  await arrive(page, 'full'); await review(page, KINDS[2].table); expect((await cells(panel(page)))[0]!['Why it needs approval']).toBe(`${P.low} | ${P.disc}`); await expect(panel(page)).not.toContainText('List price');
});
test.describe('l7', () => {
  test.use({ expectedStatuses: [403, 500] });
  test('l7 a read that fails on the server is not called "You can’t see this"', async ({ page }) => {
    const bad = `**/api/sales/orders/${ids.order}*`; await page.route(bad, (x) => x.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'Something went wrong' } }) }));
    await arrive(page, 'full'); await row(page, KINDS[0].table).filter({ hasText: '1,864' }).getByRole('button', { name: /^Review/ }).click(); await expect(panel(page)).toBeVisible(); const again = panel(page).getByRole('button', { name: 'Try again' }); await expect(again).toBeVisible({ timeout: 30_000 }); await expect(lines(panel(page))).toHaveCount(0);
    N('a failed read says', (await panel(page).innerText()).replace(/\s+/g, ' ')); await expect(panel(page)).not.toContainText(CANNOT); await expectAccessible(page);
    await page.setViewportSize({ width: 320, height: 768 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.unroute(bad); await again.focus(); await page.keyboard.press('Enter'); await expect(lines(panel(page))).toContainText('Lines part A'); await expect(again).toHaveCount(0); N('after Try again', await cells(panel(page)));
  });
});
test('l8 approving from the panel still works, by keyboard', async ({ page }) => {
  await arrive(page, 'full'); await row(page, KINDS[1].table).getByRole('button', { name: /^Review/ }).focus(); await page.keyboard.press('Enter'); await expect(lines(panel(page))).toBeVisible();
  await panel(page).getByRole('button', { name: 'Approve', exact: true }).focus(); await page.keyboard.press('Enter'); const d = page.getByRole('dialog').or(page.getByRole('alertdialog')); await d.getByRole('button', { name: 'Approve', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.approvals-outcome')).toContainText('Approved'); await expect(panel(page)).toHaveCount(0); await expect(row(page, KINDS[1].table)).toHaveCount(0);
});
// #1023: the list price is sent only to someone who may see prices, and either of them can approve.
for (const [sender, as, qty, total, rates] of [['with', 'blind', '11', '6,608.00', [null, null]], ['with', 'full', '13', '7,788.00', ['1000', null]], ['without', 'blind', '15', '8,968.00', [null, null]], ['without', 'full', '17', '10,148.00', ['1000', null]]] as const) {
  test(`l9 sent ${sender}, approved ${as === 'full' ? 'with' : 'without'} prices:read: what an order override's answer holds, and approving it`, async ({ page, baseURL }) => {
    if (sender === 'without') await seedRole('vl_seller', 'E2E lines seller, no prices', ['session:read', 'sales:read', 'sales:write']);
    const by = sender === 'with' ? r : await apiSignIn(baseURL!, (await seedPerson('vl_seller', { name: `${MAKER} two` })).email);
    const { id } = await api(by, 'post', '/sales/orders', { partyId, businessDate: today, notes: null, lines: [sold(item.a, qty, '500'), sold(item.c, '1', '100')] }); await api(by, 'post', `/sales/orders/${id}/override`, { id });
    await arrive(page, as); const ask = (await api<{ items: { id: string; recordId: string }[] }>(page.request, 'get', `/approvals/sales-order-override?input=${enc({ filter: {}, limit: 100 })}`)).items.find((x) => x.recordId === id)!.id;
    type Shown = { changed: boolean; currentHash: string; versionHash: string; version: { figures: { lines: { qty: string; rate: string; listRate: string | null; listTaxInclusive: boolean | null }[] } } };
    const mine = await one<Shown>(page.request, '/approvals/sales-order-override', ask), whole = await one<Shown>(full, '/approvals/sales-order-override', ask); N(`answer, ${as}`, mine.version.figures.lines);
    expect(mine.version.figures.lines.map((l) => (l.listRate === null ? null : n(l.listRate)))).toEqual(rates); if (as === 'blind') expect(mine.version.figures.lines.map((l) => l.listTaxInclusive)).toEqual([null, null]);
    const rest = (x: Shown) => x.version.figures.lines.map((l) => [l.qty, l.rate]); expect(rest(mine)).toEqual(rest(whole)); expect([mine.changed, mine.currentHash, mine.versionHash]).toEqual([false, whole.currentHash, whole.versionHash]);
    await row(page, KINDS[0].table).filter({ hasText: total }).getByRole('button', { name: /^Review/ }).click(); const said = await cells(panel(page)); N(`panel, ${as}`, said); expect(said[0]!['Why it needs approval']!.includes('List price 1000.00')).toBe(as === 'full'); await expect(panel(page).getByRole('alert')).toHaveCount(0);
    await panel(page).getByRole('button', { name: 'Approve', exact: true }).click(); await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button', { name: 'Approve', exact: true }).click(); await expect(page.locator('.approvals-outcome')).toContainText('Approved');
    const done = await api<{ status: string; number: string | null }>(by, 'post', `/sales/orders/${id}/confirm`, { id }); N(`confirmed, sent ${sender}, approved by ${as}`, done.status); expect(done.number).toMatch(/^SO\//); if (by !== r) await by.dispose();
  });
}
