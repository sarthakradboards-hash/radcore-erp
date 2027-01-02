// Test round only, never merged (RAD-278, #1068, D-036): goods in a rejects place go back to sale from Stock on hand → Re-inspect. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

// The refusals this round asks for on purpose.
test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [400, 403, 409, 422] });
test.describe.configure({ mode: 'serial', timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), BIKE = `Inspect scooter ${u}`, PART = `Inspect part ${u}`;
const P = { shop: `Shop floor ${u}`, rejects: `Rejects corner ${u}`, other: `Second rejects ${u}`, demo: `Demo yard ${u}`, franchise: `Franchise store ${u}` }, KIND = { shop: 'store', rejects: 'rejected', other: 'rejected', demo: 'demo', franchise: 'franchisee' } as const;
const CH = ['A', 'B', 'C'].map((x) => `MI${x}${u}`), [A, B, C] = CH.map((c) => `S${c}`) as [string, string, string];
const at = {} as Record<keyof typeof P, string>, id = { bike: '', part: '' }; let moved = '', qc: Parameters<typeof changePerson>[1], clerk: Parameters<typeof changePerson>[1];
const N = (what: string, v: unknown) => console.log(`VI ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function onHand(r: APIRequestContext, itemId: string, place: keyof typeof P) { const res = await r.get(`/api/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId, locationId: at[place], limit: 50 }))}`); expect(res.status(), await res.text()).toBe(200); return (await res.json()) as { batches: { qty: string }[]; units: { items: { serialNo: string; condition: string }[] } | null }; }
const units = async (r: APIRequestContext, place: keyof typeof P) => (await onHand(r, id.bike, place)).units!.items.map((x) => `${x.serialNo} ${x.condition}`).sort();
const pieces = async (r: APIRequestContext, place: keyof typeof P) => (await onHand(r, id.part, place)).batches.reduce((t, b) => t + Number(b.qty), 0);
const main = (page: Page) => page.locator('#main'), save = (page: Page) => page.getByRole('button', { name: 'Move back to stock' });
const to = async (page: Page, name: string) => { await page.getByRole('combobox', { name: 'To', exact: true }).fill(name); await page.getByRole('listbox').getByRole('option', { name }).first().click(); };
const find = async (page: Page, what: string) => { await page.goto('/stock/on-hand'); await page.getByLabel('Item’s SKU or name').fill(what); await page.getByRole('button', { name: 'Show', exact: true }).click(); await expect(main(page).getByRole('row').filter({ hasText: what }).first()).toBeVisible(); };
const open = async (page: Page, item: string, place = P.rejects) => { await find(page, item); await page.getByRole('link', { name: `Re-inspect ${item}, ${place}` }).click(); await expect(page.getByRole('heading', { level: 1 })).toHaveText('Re-inspect'); await expect(page.getByLabel('Condition found'), 'nothing is assumed').toHaveValue(''); };
const fits = async (page: Page, what: string) => { for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
const done = async (page: Page) => { await expect(page).toHaveURL(/\/stock\/transfers\/[0-9a-f-]{36}$/); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Transfer ST\//); return new URL(page.url()).pathname; };

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = c.request;
  try {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Inspect goods ${u}` });
    for (const [k, name, serialised] of [['bike', BIKE, true], ['part', PART, false]] as const) id[k] = (await post(r, 'post', '/items', { sku: `VI${k.toUpperCase()}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised, hasChassis: serialised, purchasePrice: '30000' })).id;
    for (const [n, k] of (Object.keys(P) as (keyof typeof P)[]).entries()) at[k] = (await post(r, 'post', '/stock/locations', { code: `V${n}-${u}`, name: P[k], kind: KIND[k] })).id;
    await receiveStock([{ itemId: id.bike, qty: '3', rate: '30000', units: CH.map((chassisNo) => ({ serialNo: `S${chassisNo}`, chassisNo })) }, { itemId: id.part, qty: '10', rate: '100' }], at.rejects, today);
  } finally { await c.close(); }
  await seedRole('vi_qc', 'E2E re-inspector', ['session:read', 'stock:read', 'items:read', 'locations:read', 'inward:qc']); await seedRole('vi_clerk', 'E2E stock clerk', ['session:read', 'stock:read', 'items:read', 'locations:read', 'stock:move']);
  const cookies = async (role: string) => { const s = await apiSignIn(baseURL!, (await seedPerson(role)).email), k = (await s.storageState()).cookies; await s.dispose(); return k; }; qc = await cookies('vi_qc'); clerk = await cookies('vi_clerk');
});
test('i1 a vehicle goes back as used, from its row', async ({ page, request }) => {
  await find(page, BIKE); await fits(page, 'stock on hand'); await open(page, BIKE);
  const from = page.getByLabel('From', { exact: true }); await expect(from).toHaveValue(at.rejects); const places = await from.locator('option').allInnerTexts(); N('from offers', places.filter((p) => p.includes(u))); expect(places.filter((p) => p.includes(u)).sort()).toEqual([P.rejects, P.other].sort());
   await expect(page.getByRole('combobox', { name: /^Item/ })).toHaveValue(BIKE); await fits(page, 'the form');
  await save(page).click(); N('empty form says', await main(page).locator('[role="alert"], .kit-error, .field-error').allInnerTexts()); await expect(main(page)).toContainText('Choose where it goes'); await expect(page.getByLabel('Condition found')).toHaveAccessibleDescription(/Choose the condition found/); await fits(page, 'the empty form refused'); await page.getByLabel('Condition found').selectOption('used');
  await to(page, P.shop); await page.getByLabel('Reason').fill('E2E: checked'); await page.getByRole('checkbox', { name: new RegExp(A) }).check(); await save(page).click(); moved = await done(page);
  for (const s of [P.rejects, P.shop, A, 'E2E: checked']) await expect(main(page)).toContainText(s); N('the transfer', (await main(page).innerText()).replace(/\s+/g, ' ')); await fits(page, 'the transfer');
  expect(await units(request, 'shop')).toEqual([`${A} used`]); expect(await units(request, 'rejects')).toEqual([`${B} new`, `${C} new`]);
});
test('i2 a place that can’t take it is refused in words, and then it goes as new', async ({ page, request }) => {
  await open(page, BIKE); await page.getByLabel('Condition found').selectOption('new'); await page.getByLabel('Reason').fill('E2E: box only'); await page.getByRole('checkbox', { name: new RegExp(B) }).check();
  for (const [place, words] of [[P.demo, 'Choose a place that sells.'], [P.other, 'Choose a place that sells.'], [P.franchise, 'Choose one of our own places, then transfer to the franchisee.']] as const) { await to(page, place); await save(page).click(); await expect(main(page).getByText(words).first(), place).toBeVisible(); await expect(page.getByRole('checkbox', { name: new RegExp(B) }), 'the tick is kept').toBeChecked(); }
  await expectAccessible(page); expect(await units(request, 'rejects')).toEqual([`${B} new`, `${C} new`]); await to(page, P.shop); await save(page).click(); await done(page); expect(await units(request, 'shop')).toEqual([`${A} used`, `${B} new`]);
});
test('i3 part of a batch goes back; more than is there is refused', async ({ page, request }) => {
  await open(page, PART); await to(page, P.shop); await page.getByLabel('Condition found').selectOption('used'); await page.getByLabel('Reason').fill('E2E: sorted'); const qty = page.getByLabel('Quantity', { exact: true }), batch = page.getByRole('textbox', { name: /^From batch B1/ });
  await qty.fill('11'); await batch.fill('11'); await save(page).click(); await expect(page).toHaveURL(/reinspect=/); await expect.poll(async () => { const s = await main(page).innerText(); return /isn’t that much|only 10|short/i.test(s); }).toBe(true); N('11 of 10 says', (await main(page).innerText()).split('\n').filter((l) => /much|short|only/i.test(l))); expect(await pieces(request, 'rejects')).toBe(10);
  await qty.fill('4'); await batch.fill('4'); await save(page).click(); await done(page); expect([await pieces(request, 'rejects'), await pieces(request, 'shop')]).toEqual([6, 4]);
});
test('i5 only someone who may re-inspect is offered it', async ({ page, request }) => {
  await changePerson(page, clerk); await find(page, PART); await expect(page.getByRole('link', { name: /^Re-inspect/ })).toHaveCount(0); await expect(page.getByRole('columnheader', { name: 'Re-inspect' })).toHaveCount(0);
  await page.goto(`/stock/transfers/new?reinspect=${at.rejects}&item=${id.part}`); await expect(save(page)).toHaveCount(0); await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Re-inspect'); N('the clerk sees', (await main(page).innerText()).replace(/\s+/g, ' '));
  await changePerson(page, qc); await open(page, PART); await to(page, P.shop); await page.getByLabel('Condition found').selectOption('used'); await page.getByLabel('Reason').fill('E2E: by QC'); await page.getByLabel('Quantity', { exact: true }).fill('1'); await page.getByRole('textbox', { name: /^From batch B1/ }).fill('1'); await save(page).click(); await done(page); N('QC lands on', (await main(page).innerText()).replace(/\s+/g, ' ')); expect(await pieces(request, 'rejects')).toBe(5);
});
test('i6 what went back is offered for sale, and the rest isn’t', async ({ page }) => {
  await page.goto('/sales/quick-bill'); const leave = page.getByLabel('Goods leave from'); await expect.poll(() => leave.locator('option').filter({ hasText: P.shop }).count()).toBe(1); await expect(leave.locator('option').filter({ hasText: P.rejects })).toHaveCount(0); await leave.selectOption({ label: P.shop });
  const scan = page.getByRole('searchbox', { name: 'Search or scan' }); await scan.fill(`VIBIKE-${u}`); await scan.press('Enter'); const line = page.getByRole('group', { name: BIKE }); await expect(line.getByRole('checkbox', { name: new RegExp(A) })).toBeVisible(); await expect(line.getByRole('checkbox', { name: new RegExp(B) })).toBeVisible(); await expect(line.getByRole('checkbox', { name: new RegExp(C) })).toHaveCount(0);
});
test('i7 cancelling puts the vehicle back in rejects as it was', async ({ page, request }) => {
  await page.goto(moved); await page.getByRole('button', { name: 'Cancel it' }).click(); const d = page.getByRole('dialog'); await d.getByLabel('Reason').fill('E2E: looked at the wrong one'); await d.getByRole('button', { name: 'Cancel it' }).click(); await expect(d).toHaveCount(0); expect(await units(request, 'rejects')).toEqual([`${A} new`, `${C} new`]); expect(await units(request, 'shop')).toEqual([`${B} new`]);
});
test('i8 an ordinary transfer is as before', async ({ page, request }) => {
  await page.goto('/stock/transfers/new'); await expect(page.getByRole('heading', { level: 1 })).toHaveText('New stock transfer'); await expect(page.getByLabel('Condition found')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'From', exact: true }).fill(P.shop); await page.getByRole('listbox').getByRole('option', { name: P.shop }).first().click(); await to(page, P.other); await page.getByLabel('Reason').fill('E2E: plain'); const item = page.getByRole('combobox', { name: /^Item/ }); await item.fill(PART); await page.getByRole('listbox').getByRole('option', { name: PART }).first().click();
  await page.getByLabel('Quantity', { exact: true }).fill('2'); await expect(page.getByRole('textbox', { name: /^From batch B1/ })).toHaveValue('2'); await page.getByRole('button', { name: 'Transfer it' }).click(); await done(page); expect([await pieces(request, 'shop'), await pieces(request, 'other')]).toEqual([3, 2]);
});
test('i9 a sellable place in the address isn’t taken as a rejects place', async ({ page, request }) => {
  await page.goto(`/stock/transfers/new?reinspect=${at.shop}&item=${id.part}`); await expect(page.getByRole('heading', { level: 1 })).toHaveText('Re-inspect'); N('From shows', await page.getByLabel('From', { exact: true }).evaluate((s) => [(s as HTMLSelectElement).value, (s as HTMLSelectElement).selectedIndex])); const before = await pieces(request, 'shop');
  await page.getByLabel('Condition found').selectOption('used'); await to(page, P.franchise); await page.getByLabel('Reason').fill('E2E: wrong place'); const batch = page.getByRole('textbox', { name: /^From batch B1/ }); if (await batch.count() > 0) { await page.getByLabel('Quantity', { exact: true }).fill('1'); await batch.fill('1'); } await save(page).click();
  await expect(main(page).getByText(/Only goods in a rejects place are re-inspected\.|Choose where it comes from|Choose the rejects place/).filter({ visible: true }).first()).toBeVisible(); await expect(page).toHaveURL(/reinspect=/); N('it says', (await main(page).innerText()).replace(/\s+/g, ' ')); expect(await pieces(request, 'shop')).toBe(before);
});
