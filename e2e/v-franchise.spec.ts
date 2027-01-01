// Test round only, never merged (RAD-278, #1157, D-053): stock for a franchise is sold, not transferred. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor, withDb } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [404, 409, 422] });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), ITEM = `Moved part ${u}`, name = { shop: `Move shop ${u}`, theirs: `Move franchise ${u}`, rejects: `Move rejects ${u}` };
const id = { item: '', batch: '', shop: '', theirs: '', rejects: '' }, SELL = 'Stock for a franchise is sold to it, not transferred. Make a sale instead.';
const N = (what: string, v: unknown) => console.log(`VT ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const send = (r: APIRequestContext, method: 'post' | 'patch' | 'put', path: string, data: unknown) => r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
const ok = async (r: APIRequestContext, path: string, data: unknown, method: 'post' | 'patch' | 'put' = 'post') => { const res = await send(r, method, path, data); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as { id: string; number: string }; };
const code = async (r: APIRequestContext, method: 'post' | 'patch', path: string, data: unknown) => { const res = await send(r, method, path, data); return res.status() === 200 ? 'done' : ((await res.json()) as { code: string }).code; };
const main = (page: Page) => page.locator('#main'), btn = (at: Page | Locator, n: string) => at.getByRole('button', { name: n, exact: true });
const fits = async (page: Page, what: string) => { for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 }); };
const transfers = () => withDb(async (db) => Number((await db.query<{ n: string }>('select count(*) n from radcore.stock_transfers where from_id = any($1) or to_id = any($1)', [[id.shop, id.theirs, id.rejects]])).rows[0]!.n));
const at = async (r: APIRequestContext, place: string) => { const res = await r.get(`/api/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId: id.item, locationId: place, limit: 5 }))}`); expect(res.status(), await res.text()).toBe(200); return Number(((await res.json()) as { position: string | null }).position ?? 0); };
const body = (fromId: string, toId: string, qty = '1') => ({ fromId, toId, businessDate: today, reason: 'E2E: move', lines: [{ itemId: id.item, qty, batches: [{ batchId: id.batch, qty }], serials: [] }] });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = c.request;
  try {
    await ok(r, '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }, 'put'); const { id: categoryId } = await ok(r, '/item-categories', { name: `Move goods ${u}` });
    id.item = (await ok(r, '/items', { sku: `VT-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' })).id;
    for (const [k, kind] of [['shop', 'store'], ['theirs', 'store'], ['rejects', 'rejected']] as const) id[k] = (await ok(r, '/stock/locations', { code: `VT${k[0]!.toUpperCase()}-${u}`, name: name[k], kind })).id;
    id.batch = (await receiveStock([{ itemId: id.item, qty: '5', rate: '100' }], id.shop, today))[id.item]!; await ok(r, '/stock/transfers', body(id.shop, id.theirs, '2')); await ok(r, '/stock/transfers', body(id.shop, id.rejects, '1'));
    // A franchisee place from before, which can't be made any more: this one's kind is changed under it.
    await withDb((db) => db.query("update radcore.locations set kind = 'franchisee' where id = $1", [id.theirs]));
  } finally { await c.close(); }
});

test('f1 no new franchisee place, nor a place changed into one; an old one is still renamed and switched off', async ({ page, request }) => {
  await page.goto('/admin/locations'); await btn(page, 'Add a location').click(); let d = page.getByRole('dialog'); await expect(d.getByRole('radio').first()).toBeVisible(); const kinds = (await d.getByRole('radio').evaluateAll((all) => all.map((x) => (x as HTMLInputElement).value))); N('kinds for a new place', kinds); expect(kinds).not.toContain('franchisee'); expect(kinds).toEqual(expect.arrayContaining(['store', 'stores', 'rejected', 'demo', 'job_work'])); await fits(page, 'a new place'); await btn(d, 'Cancel').click();
  const edit = async (k: 'shop' | 'theirs') => { await page.goto('/admin/locations'); await page.getByRole('button', { name: `Actions for location VT${k[0]!.toUpperCase()}-${u}` }).click(); await page.getByRole('menuitem', { name: 'Edit' }).click(); d = page.getByRole('dialog'); await expect(d.getByRole('radio').first()).toBeVisible(); };
  await edit('shop'); await expect(d.locator('input[type=radio][value=franchisee]')).toHaveCount(0); await btn(d, 'Cancel').click();
  await edit('theirs'); await expect(d.locator('input[type=radio][value=franchisee]')).toBeChecked(); name.theirs = `Old franchise ${u}`; await d.getByLabel('Name', { exact: true }).fill(name.theirs); await btn(d, 'Save location').click(); await expect(d).toHaveCount(0); await expect(main(page).getByRole('row').filter({ hasText: name.theirs })).toHaveCount(1);
  expect([await code(request, 'post', '/stock/locations', { code: `VTN-${u}`, name: 'Theirs', kind: 'franchisee' }), await code(request, 'patch', `/stock/locations/${id.shop}`, { id: id.shop, kind: 'franchisee' }), await code(request, 'patch', `/stock/locations/${id.theirs}`, { id: id.theirs, active: false }), await code(request, 'patch', `/stock/locations/${id.theirs}`, { id: id.theirs, active: true })]).toEqual(['sell_to_franchise', 'sell_to_franchise', 'done', 'done']);
});
test('f2 a transfer into it is refused in words and leaves nothing behind; one out of it posts', async ({ page, request }) => {
  const pick = async (label: RegExp, text: string) => { await page.getByRole('combobox', { name: label }).first().fill(text); await page.getByRole('option', { name: text }).first().click(); };
  const form = async (from: string, to: string) => { await page.goto('/stock/transfers/new'); await pick(/^From$/, from); await pick(/^To$/, to); await page.getByLabel('Reason').fill('E2E: move'); await pick(/^Item/, ITEM); await page.getByLabel('Quantity', { exact: true }).fill('1'); await page.getByLabel(/^From batch B1/).fill('1'); await btn(page, 'Transfer it').click(); };
  const before = await transfers(), stock = [await at(request, id.shop), await at(request, id.theirs)]; await form(name.shop, name.theirs); await expect(main(page)).toContainText(SELL); await expect(page).toHaveURL(/\/stock\/transfers\/new/); N('refused', flat(await main(page).innerText()).slice(0, 320)); await fits(page, 'refused'); expect(await transfers()).toBe(before); expect([await at(request, id.shop), await at(request, id.theirs)]).toEqual(stock);
  expect(await code(request, 'post', '/stock/transfers/requalify', { ...body(id.rejects, id.theirs), condition: 'used' })).toBe('sell_to_franchise'); expect(await transfers()).toBe(before);
  await form(name.theirs, name.shop); await expect(page).toHaveURL(/\/stock\/transfers\/[0-9a-f-]{36}$/); await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Transfer ST\//); expect([await at(request, id.shop), await at(request, id.theirs)]).toEqual([stock[0]! + 1, stock[1]! - 1]); await expect(btn(page, 'Send for approval again')).toHaveCount(0);
});
test('f3 a transfer left waiting from before can only be deleted, and nothing offers its approval', async ({ page, request }) => {
  const old = await withDb(async (db) => { const t = (await db.query<{ id: string }>("insert into radcore.stock_transfers (from_id, to_id, business_date, reason) values ($1, $2, $3, 'E2E: left waiting') returning id", [id.shop, id.theirs, today])).rows[0]!.id; await db.query("insert into radcore.stock_transfer_lines (transfer_id, line_no, item_id, qty, picks) values ($1, 1, $2, 1, $3)", [t, id.item, JSON.stringify({ batches: [{ batchId: id.batch, qty: '1' }], serials: [] })]); return t; });
  await page.goto('/stock/transfers'); await expect(main(page)).toContainText('Stock for a franchise is sold, not transferred.'); await fits(page, 'the list');
  await page.goto(`/stock/transfers/${old}`); await expect(page.getByRole('heading', { level: 1 })).toHaveText('Transfer not posted'); N('left waiting', flat(await main(page).innerText())); await expect(btn(page, 'Send for approval again')).toHaveCount(0); await fits(page, 'left waiting');
  for (const path of ['/stock/approvals', '/approvals', '/admin/settings']) { await page.goto(path); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForTimeout(1500); const t = await main(page).innerText(); expect(t, path).not.toMatch(/franchisee’s place|transfers to franchisees/i); await expectAccessible(page); }
  expect((await send(request, 'post', `/stock/transfers/${old}/approval`, { id: old })).status()).toBe(404);
  await page.goto(`/stock/transfers/${old}`); await btn(page, 'Delete').click(); const d = page.getByRole('dialog').or(page.getByRole('alertdialog')); await btn(d, 'Delete').click(); await expect(page).toHaveURL(/\/stock\/transfers$/); expect(await withDb(async (db) => (await db.query('select 1 from radcore.stock_transfers where id = $1', [old])).rowCount)).toBe(0);
});
