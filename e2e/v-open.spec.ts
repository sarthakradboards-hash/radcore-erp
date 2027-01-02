// Test round only, never merged (RAD-278, #1289, D-105 slice 4): opening stock takes a row for each price of a serialised item. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { addDays, formatDate, indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, seedReadyFile, seedSetting, stateFor, withDb } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('accounts'), actionTimeout: 20_000, expectedStatuses: [403, 409, 422] });
test.describe.configure({ mode: 'serial', timeout: 180_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), before = addDays(today, -1), BIKE = `VP-BIKE-${u}`, PAD = `VP-PAD-${u}`, A = `VPA-${u}`, B = `VPB-${u}`, S = [1, 2, 3, 4, 5].map((n) => `OP${n}-${u}`), id = { bike: '', pad: '', a: '', b: '', doc: '' };
const N = (what: string, v: unknown) => console.log(`VP ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
const as = async <T>(browser: Browser, baseURL: string, who: string, work: (o: APIRequestContext) => Promise<T>) => { const c = await browser.newContext({ storageState: stateFor(who), baseURL }); try { return await work(c.request); } finally { await c.close(); } };
const main = (page: Page) => page.locator('#main'), flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const fits = async (page: Page, what: string) => { for (const width of [1280, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); await expectAccessible(page); } await page.setViewportSize({ width: 1280, height: 800 }); };
const btn = (at: Page | Locator, name: string) => at.getByRole('button', { name, exact: true });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(200_000); await seedCompany(); await openYearFor(today); await openYearFor(before); await seedSetting('accounts.cut_over_date', today); const file = await seedReadyFile('import');
  await withDb((db) => db.query("insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) values ('sales.vyapar-items', $1, true, 'committed', repeat('0', 64), 0)", [file]));
  await as(browser, baseURL!, 'admin', async (r) => { const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Opening goods ${u}` });
    for (const [k, sku] of [['bike', BIKE], ['pad', PAD]] as const) id[k] = (await post(r, 'post', '/items', { sku, name: `Opening ${k} ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: k === 'bike', hasChassis: k === 'bike', purchasePrice: null })).id;
    for (const [k, code] of [['a', A], ['b', B]] as const) id[k] = (await post(r, 'post', '/stock/locations', { code, name: `Opening ${k} ${u}`, kind: 'store' })).id; });
});

const HEADER = 'SKU,Place,Quantity,Value,Serials,Chassis', ch = (...n: number[]) => n.map((i) => `CH${S[i]}`).join(';'), se = (...n: number[]) => n.map((i) => S[i]).join(';');
const choose = async (page: Page, name: string, rows: string[]) => { await page.getByLabel('Opening stock file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from([HEADER, ...rows].join('\n')) }); await expect(main(page)).toContainText(`${name} is uploaded.`); await btn(main(page), 'Check the opening stock file').click(); };
const good = () => [`${BIKE},${A},2,1000.01,${se(0, 1)},${ch(0, 1)}`, `${PAD},${A},4,600,,`, `${BIKE},${A},1,437.00,${se(2)},${ch(2)}`, `${PAD},${B},1,150,,`, `${BIKE},${B},1,999.00,${se(3)},${ch(3)}`, `${BIKE},${A},1,437.00,${se(4)},${ch(4)}`];

test('p1 the check: a second row of an item without serials is refused, a scooter’s is not; a serial on two rows is', async ({ page }) => {
  await page.goto('/accounts/vyapar'); await expect(main(page)).toContainText('may take several rows at a place, one for each price');
  await choose(page, 'bad.csv', [`${BIKE},${A},1,612.00,${se(0)},${ch(0)}`, `${PAD},${A},4,600,,`, `${BIKE},${A},1,437.00,${se(1)},${ch(1)}`, `${PAD},${A},2,500,,`, `${BIKE},${A},1,437.00,${se(0)},${ch(2)}`]);
  const problems = page.getByRole('region', { name: 'Problems in the file' }); await expect(problems).toBeVisible({ timeout: 60_000 }); const rows = (await problems.locator('tbody tr').allInnerTexts()).map(flat); N('the problems', rows);
  expect(rows.filter((r) => /Place/.test(r)), 'only the pads’ second row').toHaveLength(1); expect(rows.find((r) => /Place/.test(r))).toContain('This item is at this place on another row: give it one row'); expect(rows.filter((r) => /Serials/.test(r))).toHaveLength(1); expect(rows).toHaveLength(2);
  await expect(main(page).getByRole('button', { name: /^Import / })).toHaveCount(0); await fits(page, 'the problems');
});
test('p2 a good sheet with one scooter on three rows imports; its page shows each row and the whole value', async ({ page, request }) => {
  await page.goto('/accounts/vyapar'); await choose(page, 'good.csv', good()); await expect(main(page)).toContainText('No problems: 6 rows are ready.', { timeout: 60_000 });
  await btn(main(page), 'Import 6 rows').click(); await btn(page.getByRole('dialog').or(page.getByRole('alertdialog')), 'Import 6 rows').click(); await expect(main(page)).toContainText('Saved, and waiting for approval.', { timeout: 60_000 });
  const doc = (await get<{ items: { id: string; status: string; lines: number; businessDate: string; totals: { value: string } }[] }>(request, '/opening-balances', { filter: { kind: 'stock' }, limit: 5 })).items[0]!; id.doc = doc.id; expect([doc.status, doc.lines, doc.totals.value, doc.businessDate]).toEqual(['draft', 6, '3623.01', before]);
  await page.goto(`/accounts/vyapar/opening/${id.doc}`); const table = main(page).getByRole('table').first(); await expect(table.locator('tbody tr')).toHaveCount(6); N('its lines', (await table.locator('tbody tr').allInnerTexts()).map(flat)); await expect(main(page)).toContainText('₹3,623.01'); await expect(main(page)).toContainText(formatDate(before)); await expect(btn(main(page), 'Approve and post')).toHaveCount(0); await fits(page, 'the opening document');
});
test('p3 the Owner approves it: each scooter is worth its own row, and the totals agree', async ({ browser, baseURL }) => {
  const c = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }); try {
    const page = await c.newPage(), r = c.request; await page.goto(`/accounts/vyapar/opening/${id.doc}`); await btn(main(page), 'Approve and post').click(); await btn(page.getByRole('dialog').or(page.getByRole('alertdialog')), 'Approve and post').click(); await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(/^Opening stock OB/); await expect(main(page)).toContainText('Posted');
    const costs = await withDb(async (db) => (await db.query<{ serial_no: string; cost: string }>('select serial_no, cost::text from radcore.units where item_id = $1 order by serial_no', [id.bike])).rows.map((x) => x.cost)); N('each scooter’s cost', costs);
    expect(costs.slice(2)).toEqual(['437.00', '999.00', '437.00']); expect([...costs.slice(0, 2)].sort()).toEqual(['500.00', '500.01']);
    const held = async (itemId: string) => Object.fromEntries((await get<{ items: { locationId: string; qty: string; value: string }[] }>(r, '/reports/stock-valuation', { filter: { itemId }, limit: 50 })).items.map((x) => [x.locationId === id.a ? 'a' : 'b', [Number(x.qty), Number(x.value)]]));
    expect(await held(id.bike)).toEqual({ a: [4, 1874.01], b: [1, 999] }); expect(await held(id.pad)).toEqual({ a: [4, 600], b: [1, 150] });
    const batchId = await withDb(async (db) => (await db.query<{ id: string }>('select id from radcore.batches where item_id = $1', [id.bike])).rows); expect(batchId, 'one batch, the document’s').toHaveLength(1);
    await as(browser, baseURL!, 'admin', (o) => post(o, 'post', '/stock/transfers', { fromId: id.a, toId: id.b, businessDate: today, reason: 'E2E: move', lines: [{ itemId: id.bike, qty: '1', batches: [{ batchId: batchId[0]!.id, qty: '1' }], serials: [S[2]] }] })); expect(await held(id.bike), 'a cheap one moved at its own cost').toEqual({ a: [3, 1437.01], b: [2, 1436] });
    N('books check', JSON.stringify(await get<object>(r, '/books/check', {})).slice(0, 200));
  } finally { await c.close(); } });
