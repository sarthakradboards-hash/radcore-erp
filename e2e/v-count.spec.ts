// Test round only, never merged (RAD-278, #1054, D-067): a count with a line that matches the books is sent, approved by someone else and posted; so is one where all match. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { indiaDate, percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import type { APIRequestContext, Page } from '@playwright/test';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });
const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e', SEED = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const u = randomBytes(3).toString('hex').toUpperCase(), today = () => indiaDate(new Date()), S = [`VC1-${u}`, `VC2-${u}`];
const N = (what: string, v: unknown) => console.log(`VC ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const items = { same: { name: `Same charger ${u}`, sku: `VS-${u}`, id: '' }, off: { name: `Other helmet ${u}`, sku: `VO-${u}`, id: '' }, bike: { name: `Serial scooter ${u}`, sku: `VB-${u}`, id: '' } };
const place = { name: `Count room ${u}`, id: '' }, run = { mixed: '', all: '', serial: '' }; let batch: Record<string, string> = {}, lastPost = 0;
test.beforeAll(async () => {
  await seedCompany(); await openYearFor(today()); const pool = new pg.Pool({ connectionString: APP_URL, max: 3 });
  try {
    const staff: Principal = { kind: 'user', userId: randomUUID(), ownScope: [], permissions: ['items:write', 'locations:write', 'gst:write', 'cost:read'] };
    await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, staff, randomUUID(), async (ctx: Ctx) => {
      await openFinancialYear(ctx, today()); const { id: categoryId } = await addCategory(ctx, { name: `Count cat ${u}` }), hsn = `8507${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-04-01', rate: percentString().parse('18'), source: 'E2E', note: null, reason: 'E2E' });
      for (const [k, i] of Object.entries(items)) i.id = (await addItem(ctx, { sku: i.sku, name: i.name, categoryId, hsn, unit: 'NOS', barcode: null, serialised: k === 'bike', hasChassis: k === 'bike', purchasePrice: null })).id;
      place.id = (await addPlace(ctx, { code: `VC${u}`, name: place.name, kind: 'stores' })).id;
    });
  } finally { await pool.end(); }
  batch = await receiveStock([{ itemId: items.same.id, qty: '20', rate: '500.00' }, { itemId: items.off.id, qty: '10', rate: '300.00' }, { itemId: items.bike.id, qty: '2', rate: '40000.00', units: S.map((s, n) => ({ serialNo: s, chassisNo: `CH${n}${u}` })) }], place.id, today()); lastPost = Date.now();
});
const onHand = async (request: APIRequestContext, itemId: string) => { const r = await request.get(`/api/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId, locationId: place.id, limit: 5 }))}`); expect(r.status(), await r.text()).toBe(200); return Number(((await r.json()) as { position: string }).position); };
const stock = async (request: APIRequestContext) => [await onHand(request, items.same.id), await onHand(request, items.off.id), await onHand(request, items.bike.id)];
/** The books of a count, straight from the database: its entry's lines and its stock movements. */
async function books(url: string) {
  const c = new pg.Client({ connectionString: SEED }); await c.connect();
  try {
    const id = url.split('/').at(-1), count = (await c.query('select status, number, posted_entry_id from radcore.stock_counts where id = $1', [id])).rows[0] as { status: string; number: string | null; posted_entry_id: string | null };
    const lines = (await c.query('select found::text, book::text, difference::text, value::text from radcore.stock_count_lines where count_id = $1 order by line_no', [id])).rows;
    const entry = count.posted_entry_id === null ? [] : (await c.query('select debit::text, credit::text from radcore.journal_lines where entry_id = $1 order by debit desc', [count.posted_entry_id])).rows;
    const moves = (await c.query("select direction, qty::text from radcore.stock_movements where source_table = 'stock_counts' and source_id = $1", [id])).rows;
    return { ...count, lines, entry, moves };
  } finally { await c.end(); }
}
// The count's books are as at its minute, so it waits for the minute of the last posting to pass.
const nextMinute = async (page: Page) => { if (Math.floor(Date.now() / 60_000) === Math.floor(lastPost / 60_000)) await page.waitForTimeout(61_500 - (Date.now() % 60_000)); };
async function write(page: Page, reason: string, lines: { name: string; found: string }[]) {
  await nextMinute(page); await page.goto('/stock/counts/new'); const at = page.getByRole('combobox', { name: /^Place$/ }); await at.click(); await at.fill(place.name); await page.getByRole('option', { name: new RegExp(place.name) }).first().click();
  await page.getByLabel('Reason').fill(reason);
  for (const [n, l] of lines.entries()) {
    if (n > 0) await page.getByRole('button', { name: 'Add a line' }).click(); const set = page.getByRole('group', { name: new RegExp(`^Line ${n + 1}\\b`) }), item = set.getByRole('combobox', { name: /^Item/ });
    await item.click(); await item.fill(l.name); await page.getByRole('option', { name: new RegExp(l.name) }).first().click(); await set.getByLabel('Batch', { exact: true }).selectOption({ label: 'B1' }); await set.getByLabel('Found', { exact: true }).fill(l.found);
  }
  await expectAccessible(page); await page.getByRole('button', { name: 'Save the count' }).click(); await expect(page).toHaveURL(/\/stock\/counts\/[0-9a-f-]{36}$/); return new URL(page.url()).pathname;
}
const shows = async (page: Page, rows: [string, string, string, string][]) => { for (const [sku, found, book, diff] of rows) { const cells = page.getByRole('row').filter({ hasText: sku }).getByRole('cell'); await expect(cells.nth(2)).toHaveText(found); await expect(cells.nth(3)).toHaveText(book); await expect(cells.nth(4)).toHaveText(diff); } };
async function send(page: Page) {
  await page.getByRole('button', { name: 'Send for approval' }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Send for approval' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('This is waiting for someone else’s approval. Nothing has changed in stock yet; approving it posts it.')).toBeVisible();
}
async function approve(page: Page, url: string) {
  await page.goto('/stock/approvals'); const counts = page.getByRole('region', { name: 'Counts' });
  await counts.getByRole('row').filter({ has: page.locator(`a[href="${url}"]`) }).getByRole('button', { name: /^Review what .* asked$/ }).click(); await expect(counts.getByRole('heading', { level: 3, name: /^Asked by / })).toBeVisible({ timeout: 15_000 }); await expectAccessible(page);
  await counts.getByRole('button', { name: 'Approve and post' }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Approve and post' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByRole('status').filter({ hasText: 'Approved and posted' }).first()).toBeAttached(); lastPost = Date.now();
  await page.goto(url); await expect(page.getByRole('heading', { level: 1, name: /^Count \S+/ })).toBeVisible(); await expect(page.getByRole('list', { name: 'Where it is' }).getByRole('listitem')).toHaveText(['Draft (done)', 'Posted (now)']); await expectAccessible(page);
}
async function undo(page: Page, url: string) {
  await page.goto(url); await page.getByRole('button', { name: 'Cancel it' }).click(); await page.getByRole('dialog').getByLabel('Reason').fill('Counted twice'); await page.getByRole('dialog').getByRole('button', { name: 'Cancel it' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Where it is' }).getByRole('listitem')).toHaveText(['Draft (done)', 'Posted (done)', 'Cancelled (now)']); lastPost = Date.now();
}
test.describe('stores counts, one line matching', () => { test.use({ storageState: stateFor('stores') });
  test('c1 a count with one line that matches and one that doesn’t is sent', async ({ page, request }) => {
    expect(await stock(request)).toEqual([20, 10, 2]); run.mixed = await write(page, 'One matches, one is short', [{ name: items.same.name, found: '20' }, { name: items.off.name, found: '8' }]);
    await shows(page, [[items.same.sku, '20', '20', '0'], [items.off.sku, '8', '10', '-2']]); await send(page); expect(await stock(request)).toEqual([20, 10, 2]);
  });
});
test.describe('owner approves the mixed one', () => { test.use({ storageState: stateFor('owner') });
  test('c2 it posts: only the short line moves', async ({ page, request }) => {
    await approve(page, run.mixed); await shows(page, [[items.same.sku, '20', '20', '0'], [items.off.sku, '8', '10', '-2']]); expect(await stock(request)).toEqual([20, 8, 2]);
    const b = await books(run.mixed); N('one matching, one short', b); expect(b.moves).toEqual([{ direction: 'out', qty: '2.000' }]); expect(b.entry.length).toBe(2);
  });
});
test.describe('stores counts, all matching', () => { test.use({ storageState: stateFor('stores') });
  test('c3 a count where every line matches is sent; so is one whose serials all match beside a gain', async ({ page, request, baseURL }) => {
    run.all = await write(page, 'Everything matches', [{ name: items.same.name, found: '20' }, { name: items.off.name, found: '8' }]); await shows(page, [[items.same.sku, '20', '20', '0'], [items.off.sku, '8', '8', '0']]); await send(page);
    const post = async (path: string, data: object) => { const r = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin } }); expect(r.status(), `${path}: ${await r.text()}`).toBe(200); return (await r.json()) as { id: string }; };
    const { id } = await post('/stock/counts', { locationId: place.id, countedAt: new Date().toISOString(), businessDate: today(), reason: 'Serials match, one helmet found', lines: [{ itemId: items.bike.id, batchId: batch[items.bike.id], qty: '2', serials: S }, { itemId: items.off.id, batchId: batch[items.off.id], qty: '9', serials: [] }] });
    run.serial = `/stock/counts/${id}`; await page.goto(run.serial); await shows(page, [[items.bike.sku, '2', '2', '0'], [items.off.sku, '9', '8', '1']]); await send(page); expect(await stock(request)).toEqual([20, 8, 2]);
  });
});
test.describe('owner approves and undoes', () => { test.use({ storageState: stateFor('owner') });
  test('c4 the one where all match posts, takes a number and moves nothing', async ({ page, request }) => {
    await approve(page, run.all); expect(await stock(request)).toEqual([20, 8, 2]); const b = await books(run.all); N('all matching', b); expect(b).toMatchObject({ status: 'posted', posted_entry_id: null, moves: [], entry: [] }); expect(b.number).not.toBeNull(); for (const l of b.lines) expect(l).toMatchObject({ difference: '0.000', value: '0.00' });
    N('its lines as shown', await page.getByRole('row').allInnerTexts()); await page.goto('/stock/counts'); await expect(page.getByRole('link', { name: b.number! })).toBeVisible();
  });
  test('c5 matching serials beside a gain post; only the gain moves', async ({ page, request }) => { await approve(page, run.serial); expect(await stock(request)).toEqual([20, 9, 2]); const b = await books(run.serial); N('serials matching, one found', b); expect(b.moves).toEqual([{ direction: 'in', qty: '1.000' }]); });
  test('c6 each can be cancelled: the stock goes back, or stays where nothing moved', async ({ page, request }) => {
    await undo(page, run.all); expect(await stock(request)).toEqual([20, 9, 2]); await undo(page, run.serial); expect(await stock(request)).toEqual([20, 8, 2]); await undo(page, run.mixed); expect(await stock(request)).toEqual([20, 10, 2]);
  });
});
