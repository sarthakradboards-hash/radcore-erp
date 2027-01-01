// Test round only, never merged (RAD-278, #1060, D-036): a sold vehicle comes back into a rejects place, by a delivery return and by a credit note; it isn't
// offered for sale there, and is again after re-inspection. Re-inspection has no screen, so it goes through the API. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
test.describe.configure({ mode: 'serial', timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), DEALER = `Rejects dealer ${u}`, ITEM = `Rejects scooter ${u}`, SHOP = `Sales floor ${u}`, REJECTS = `Damaged corner ${u}`;
const CH = ['A', 'B', 'C'].map((x) => `MR${x}${u}`), [A, B, C] = CH.map((c) => `S${c}`) as [string, string, string];
const run = { itemId: '', shop: '', rejects: '', batch: '', partyId: '', order1: '', line1: '', delivery1: '', order2: '', delivery2: '', invoice: '', invoiceNo: '', order3: '', order3No: '', line3: '', ret: '', credit: '' };
const N = (what: string, v: unknown) => console.log(`VR ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const raw = (r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
async function api<T>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await raw(r, method, path, data); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true }), dialog = (page: Page) => page.getByRole('dialog'), heading = (page: Page) => page.getByRole('heading', { level: 1 });
const options = async (l: Locator) => { await expect(l).toBeVisible(); await expect.poll(() => l.locator('option').count()).toBeGreaterThan(1); return (await l.locator('option').allInnerTexts()).filter((o) => o.includes(u)); };
async function widths(page: Page) { for (const width of [768, 390, 320]) { await page.setViewportSize({ width, height: 720 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `at ${width}`).toBeLessThanOrEqual(0); } await expectAccessible(page); await page.setViewportSize({ width: 1366, height: 768 }); }
const units = async (r: APIRequestContext, place: string) => (await get<{ units: { items: { serialNo: string; condition: string }[] } | null }>(r, '/stock/on-hand', { itemId: run.itemId, locationId: place, limit: 50 })).units!.items.map((x) => `${x.serialNo} ${x.condition}`).sort();

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const r = admin.request, o = owner.request; await openYearFor(today);
    await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Rejects goods ${u}` });
    run.itemId = (await api<{ id: string }>(r, 'post', '/items', { sku: `RJ-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '30000' })).id;
    run.shop = (await api<{ id: string }>(r, 'post', '/stock/locations', { code: `RS-${u}`, name: SHOP, kind: 'store' })).id; run.rejects = (await api<{ id: string }>(r, 'post', '/stock/locations', { code: `RR-${u}`, name: REJECTS, kind: 'rejected' })).id;
    run.batch = (await receiveStock([{ itemId: run.itemId, qty: '3', rate: '30000', units: CH.map((chassisNo) => ({ serialNo: `S${chassisNo}`, chassisNo })) }], run.shop, today))[run.itemId]!;
    run.partyId = (await api<{ id: string }>(r, 'post', '/parties', { name: DEALER, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    await api(r, 'put', `/parties/${run.partyId}/credit`, { id: run.partyId, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
    const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Rejects list ${u}`, taxInclusive: false }); await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: run.itemId, rate: '45000.00' }] }); await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const pending = await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/price-list', { filter: {}, limit: 100 }), ask = pending.items.find((p) => p.recordId === list.draftId)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/price-list/${ask}`, { id: ask });
    await api(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); await api(o, 'put', `/sales/party-price-lists/${run.partyId}`, { partyId: run.partyId, priceListId: list.id, reason: 'E2E: price list' });
    const order = async () => { const { id } = await api<{ id: string }>(r, 'post', '/sales/orders', { partyId: run.partyId, businessDate: today, notes: null, lines: [{ itemId: run.itemId, qty: '1', rate: '45000.00', discountPercent: '0' }] }), { number } = await api<{ number: string }>(r, 'post', `/sales/orders/${id}/confirm`, { id }); return { id, number, line: (await get<{ lines: { id: string }[] }>(r, `/sales/orders/${id}`, { id })).lines[0]!.id }; };
    const deliver = async (orderId: string, line: string, serial: string) => { const { id } = await api<{ id: string }>(r, 'post', '/sales/deliveries', { orderId, locationId: run.shop, businessDate: today, notes: null, lines: [{ orderLineId: line, qty: '1', batches: [{ batchId: run.batch, qty: '1' }], serials: [serial] }] }); await api(r, 'post', `/sales/deliveries/${id}/post`, { id }); return id; };
    const one = await order(), two = await order(), three = await order(); Object.assign(run, { order1: one.id, line1: one.line, order2: two.id, order3: three.id, order3No: three.number, line3: three.line }); run.delivery1 = await deliver(one.id, one.line, A); run.delivery2 = await deliver(two.id, two.line, B);
    const out = await get<{ lines: { id: string; qty: string }[] }>(r, `/sales/deliveries/${run.delivery2}`, { id: run.delivery2 }); run.invoice = (await api<{ id: string }>(r, 'post', '/sales/invoices', { partyId: run.partyId, businessDate: today, notes: null, shipTo: null, lines: out.lines.map((l) => ({ deliveryLineId: l.id, qty: l.qty })) })).id; await api(r, 'post', `/sales/invoices/${run.invoice}/post`, { id: run.invoice });
    run.invoiceNo = (await get<{ number: string }>(r, `/sales/invoices/${run.invoice}`, { id: run.invoice })).number;
  } finally { await admin.close(); await owner.close(); }
});

test('r1 a delivery return takes vehicle A back into the rejects place', async ({ page, request }) => {
  expect(await units(request, run.shop)).toEqual([`${C} new`]); await page.goto(`/sales/deliveries/${run.delivery1}`); await page.getByRole('link', { name: 'Return', exact: true }).click();
  const line = page.getByRole('group', { name: /^Line 1\b/ }), to = page.getByLabel('Return to'); await expect(line).toContainText(ITEM); expect((await options(to)).sort()).toEqual([REJECTS, SHOP].sort()); await to.selectOption({ label: REJECTS });
  await line.getByRole('checkbox', { name: new RegExp(A) }).check(); await line.getByRole('textbox', { name: /^Into / }).first().fill('1'); await widths(page); await btn(page, 'Save the return').click();
  await expect(page).toHaveURL(/\/sales\/delivery-returns\/[0-9a-f-]{36}$/); run.ret = new URL(page.url()).pathname; await expect(page.locator('#main')).toContainText(REJECTS);
  await page.getByRole('link', { name: 'Edit', exact: true }).or(page.locator('a[href$="/edit"]')).first().click(); await expect(page.getByLabel('Return to').locator('option:checked'), 'an edit keeps the rejects place').toHaveText(REJECTS); await page.goto(run.ret);
  await btn(page, 'Post').click(); await dialog(page).getByRole('button', { name: 'Post', exact: true }).click(); await expect(dialog(page)).toHaveCount(0); await expect(heading(page)).not.toContainText('Draft'); expect(await units(request, run.rejects)).toEqual([`${A} new`]);
});
test('r2 a credit note with goods takes vehicle B back into the rejects place', async ({ page }) => {
  await page.goto('/sales/credit-notes/new'); await page.getByRole('radio', { name: 'Goods back' }).check(); await page.getByRole('combobox', { name: 'Invoice', exact: true }).fill(run.invoiceNo); await page.getByRole('option', { name: run.invoiceNo }).click(); await btn(page, 'Add its lines').click();
  const to = page.getByLabel('Goods come back to'); expect((await options(to)).sort()).toEqual([REJECTS, SHOP].sort()); await to.selectOption({ label: REJECTS }); await page.getByLabel('Reason').fill('E2E: came back damaged'); await page.getByRole('checkbox', { name: new RegExp(B) }).check(); await widths(page);
  await btn(page, 'Save the credit note').click(); await expect(page).toHaveURL(/\/sales\/credit-notes\/[0-9a-f-]{36}$/); run.credit = new URL(page.url()).pathname; await expect(page.locator('#main')).toContainText(REJECTS);
  await btn(page, 'Send for approval').click(); await dialog(page).getByRole('button', { name: 'Send for approval' }).click(); await expect(dialog(page)).toHaveCount(0); await expect(btn(page, 'Send for approval')).toHaveCount(0);
});
test.describe('owner', () => { test.use({ storageState: stateFor('owner') });
  test('r3 the owner approves the credit note', async ({ page, request }) => {
    await page.goto('/approvals'); const row = page.getByRole('row').filter({ hasText: DEALER }); await row.getByRole('button', { name: /^Review: / }).click(); await btn(page, 'Approve').click(); await dialog(page).getByRole('button', { name: 'Approve' }).click(); await expect(row).toHaveCount(0);
    await page.goto(run.credit); await expect(heading(page)).not.toContainText('Draft'); expect(await units(request, run.rejects)).toEqual([`${A} new`, `${B} new`]); expect(await units(request, run.shop)).toEqual([`${C} new`]);
  });
});
/** The units each selling screen offers at the shop, and the places it offers. */
async function offered(page: Page, orderId: string) {
  const seen: Record<string, string[]> = {}, ticks = async (l: Locator) => { await expect(l.getByRole('checkbox', { name: new RegExp(C) })).toBeVisible(); return (await l.getByRole('checkbox').evaluateAll((all) => all.map((x) => x.closest('label')?.textContent ?? ''))).filter((s) => s.includes(u)).map((s) => s.split(',')[0]!).sort(); };
  await page.goto(`/sales/orders/${orderId}`); await page.getByRole('navigation', { name: 'Related records' }).getByRole('link', { name: 'Delivery', exact: true }).click(); const from = page.getByLabel('Deliver from'); seen['delivery places'] = await options(from); await from.selectOption({ label: SHOP }); seen['delivery units'] = await ticks(page.getByRole('group', { name: /^Line 1\b/ }));
  await page.goto('/sales/quick-bill'); const leave = page.getByLabel('Goods leave from'); seen['quick bill places'] = await options(leave); await leave.selectOption({ label: SHOP }); await page.getByRole('searchbox', { name: 'Search or scan' }).fill(`RJ-${u}`); await page.getByRole('searchbox', { name: 'Search or scan' }).press('Enter'); seen['quick bill units'] = await ticks(page.getByRole('group', { name: ITEM }));
  await page.goto('/sales/invoices/new-items'); seen['new invoice places'] = await options(page.getByLabel('Goods leave from'));
  await page.goto('/sales/bookings/new'); const order = page.getByRole('combobox', { name: 'Order', exact: true }); await order.fill(run.order3No); await page.getByRole('option', { name: new RegExp(run.order3No.replaceAll('/', '\\/')) }).first().click(); await page.getByLabel('Order line').selectOption({ index: 1 });
  const at = page.getByLabel('See the units at'); seen['booking places'] = await options(at); await at.selectOption({ label: SHOP }); await expect(btn(page, `Use ${C}`)).toBeVisible(); seen['booking units'] = (await page.getByRole('button', { name: /^Use S/ }).allInnerTexts()).map((s) => s.replace('Use ', '')).sort(); return seen;
}
test.describe('in the rejects place', () => { test.use({ expectedStatuses: [409, 422] });
  test('r4 neither vehicle is offered on any selling screen, and the server refuses to sell one from there', async ({ page, request }) => {
    const seen = await offered(page, run.order1); N('offered while in rejects', seen); for (const [k, v] of Object.entries(seen)) expect(v, k).toEqual([k.endsWith('places') ? SHOP : C]);
    // Typed by hand on the booking form, which takes any serial.
    await page.getByLabel('Serial number of the unit').fill(A); await page.locator('input[name="amount"]').fill('1000'); const account = page.locator('select[name="accountId"]'); await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! }); await btn(page, 'Save the booking').click(); await expect(page.getByText('That unit is at a place that doesn’t sell, so it can’t be booked.').first()).toBeVisible();
    const refused = async (what: string, path: string, data: object, code: string) => { const res = await raw(request, 'post', path, data), body = (await res.json()) as { code: string }; N(what, [res.status(), body.code]); expect(body.code, what).toBe(code); };
    const line = { orderLineId: run.line1, qty: '1', batches: [{ batchId: run.batch, qty: '1' }], serials: [A] }; await refused('a delivery from the rejects place', '/sales/deliveries', { orderId: run.order1, locationId: run.rejects, businessDate: today, notes: null, lines: [line] }, 'place_not_sellable');
    const away = await raw(request, 'post', '/sales/deliveries', { orderId: run.order1, locationId: run.shop, businessDate: today, notes: null, lines: [line] }), b = (await away.json()) as { id?: string; code?: string }; N('a delivery naming A at the shop, saved', [away.status(), b.code ?? 'draft']); if (b.id !== undefined) { const posted = await raw(request, 'post', `/sales/deliveries/${b.id}/post`, { id: b.id }); N('and posted', [posted.status(), await posted.text()]); expect(posted.status()).not.toBe(200); await request.delete(`/api/sales/deliveries/${b.id}`, { headers: { 'idempotency-key': randomUUID(), origin } }); }
    await refused('a plain transfer back to the shop', '/stock/transfers', { fromId: run.rejects, toId: run.shop, businessDate: today, reason: 'E2E: short cut', lines: [{ itemId: run.itemId, qty: '1', batches: [{ batchId: run.batch, qty: '1' }], serials: [A] }] }, 'needs_qc');
    await page.goto('/stock/units'); N('units list', (await page.getByRole('row').filter({ hasText: u }).allInnerTexts()).map((s) => s.replace(/\s+/g, ' '))); expect(await units(request, run.rejects)).toEqual([`${A} new`, `${B} new`]);
  });
});
test('r5 after re-inspection both are offered again', async ({ page, request }) => {
  for (const [serial, condition] of [[A, 'new'], [B, 'used']] as const) await api(request, 'post', '/stock/transfers/requalify', { fromId: run.rejects, toId: run.shop, businessDate: today, reason: 'E2E: inspected again', condition, lines: [{ itemId: run.itemId, qty: '1', batches: [{ batchId: run.batch, qty: '1' }], serials: [serial] }] });
  expect(await units(request, run.rejects)).toEqual([]); expect(await units(request, run.shop)).toEqual([`${A} new`, `${B} used`, `${C} new`]); const seen = await offered(page, run.order1); N('offered after re-inspection', seen); for (const [k, v] of Object.entries(seen)) expect(v, k).toEqual(k.endsWith('places') ? [SHOP] : [A, B, C]);
});
test('r6 and both are sold again on the screens', async ({ page, request }) => {
  const back = await get<{ status: string; lines: { delivered?: string }[] }>(request, `/sales/orders/${run.order2}`, { id: run.order2 }); N('the credited order', back);
  for (const [order, serial] of [[run.order1, A], [run.order3, B]] as const) {
    await page.goto(`/sales/orders/${order}`); await page.getByRole('navigation', { name: 'Related records' }).getByRole('link', { name: 'Delivery', exact: true }).click(); await page.getByLabel('Deliver from').selectOption({ label: SHOP }); await page.getByRole('group', { name: /^Line 1\b/ }).getByRole('checkbox', { name: new RegExp(serial) }).check(); await btn(page, 'Save the delivery').click(); await expect(page).toHaveURL(/\/sales\/deliveries\/[0-9a-f-]{36}$/);
    await btn(page, 'Validate').click(); await dialog(page).getByRole('button', { name: 'Validate' }).click(); await expect(heading(page)).toHaveText(/^Delivery \S+/);
  }
  expect(await units(request, run.shop)).toEqual([`${C} new`]);
});
