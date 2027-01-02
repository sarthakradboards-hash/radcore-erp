// Test round only, never merged (RAD-278, #1070, D-081): goods found name their batch, are approved by someone else and rise in that batch only. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { indiaDate, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import type { APIRequestContext, Page } from '@playwright/test';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000 });
const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e', SEED = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const u = randomBytes(3).toString('hex').toUpperCase(), today = () => indiaDate(new Date()), S = [`VB1-${u}`, `VB2-${u}`, `VB3-${u}`];
const N = (what: string, v: unknown) => console.log(`VB ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const items = { lot: { name: `Batch charger ${u}`, sku: `BL-${u}`, id: '' }, gone: { name: `Sold out helmet ${u}`, sku: `BG-${u}`, id: '' }, never: { name: `Never bought mat ${u}`, sku: `BN-${u}`, id: '' }, bike: { name: `Serial scooter ${u}`, sku: `BB-${u}`, id: '' } };
const place = { name: `Found room ${u}`, id: '' }, other = { name: `Far store ${u}`, id: '' }, run = { lot: '', bike: '', unnamed: '', never: '', gone: '' }, batch: Record<string, string> = {};
test.beforeAll(async () => {
  await seedCompany(); await openYearFor(today()); const pool = new pg.Pool({ connectionString: APP_URL, max: 3 });
  try {
    const staff: Principal = { kind: 'user', userId: randomUUID(), ownScope: [], permissions: ['items:write', 'locations:write', 'gst:write', 'cost:read'] };
    await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, staff, randomUUID(), async (ctx: Ctx) => {
      await openFinancialYear(ctx, today()); const { id: categoryId } = await addCategory(ctx, { name: `Count cat ${u}` }), hsn = `8507${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-04-01', rate: percentString().parse('18'), source: 'E2E', note: null, reason: 'E2E' });
      for (const [k, i] of Object.entries(items)) i.id = (await addItem(ctx, { sku: i.sku, name: i.name, categoryId, hsn, unit: 'NOS', barcode: null, serialised: k === 'bike', hasChassis: k === 'bike', purchasePrice: unitPriceString().parse('100') })).id;
      place.id = (await addPlace(ctx, { code: `VB${u}`, name: place.name, kind: 'stores' })).id; other.id = (await addPlace(ctx, { code: `VX${u}`, name: other.name, kind: 'stores' })).id;
    });
    const qty = (s: string) => quantityString().parse(s), move = (p: object) => runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(), async (ctx) => { await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: today(), ...p } as never); });
    const come = (itemId: string, locationId: string, batchNo: string, n: string, units?: object[]) => move({ ins: [{ itemId, locationId, qty: qty(n), rate: unitPriceString().parse('100'), ...(units === undefined ? {} : { units }), batches: [{ batchNo, qty: qty(n) }] }] });
    await come(items.lot.id, place.id, 'B1', '10'); await come(items.lot.id, place.id, 'B2', '6'); await come(items.lot.id, other.id, 'B3', '4'); await come(items.gone.id, place.id, 'G1', '3'); await come(items.bike.id, place.id, 'S1', '1', [{ serialNo: S[0], chassisNo: `CH0${u}` }]);
    const su = new pg.Client({ connectionString: SEED }); await su.connect(); try { for (const r of (await su.query('select id, batch_no from radcore.batches where item_id = any($1)', [Object.values(items).map((i) => i.id)])).rows as { id: string; batch_no: string }[]) batch[r.batch_no] = r.id; } finally { await su.end(); }
    await move({ outs: [{ itemId: items.gone.id, locationId: place.id, qty: qty('3'), batches: [{ batchId: batch['G1'], qty: qty('3') }] }] });
  } finally { await pool.end(); }
});
const read = async (r: APIRequestContext, itemId: string, at: string) => { const res = await r.get(`/api/stock/on-hand?input=${encodeURIComponent(JSON.stringify({ itemId, locationId: at, limit: 50 }))}`); expect(res.status(), await res.text()).toBe(200); return (await res.json()) as { position: string; batches: { batchNo: string | null; qty: string }[] }; };
const lots = async (r: APIRequestContext) => Object.fromEntries([...(await read(r, items.lot.id, place.id)).batches, ...(await read(r, items.lot.id, other.id)).batches].map((b) => [b.batchNo, Number(b.qty)]));
const line = (page: Page, n = 1) => page.getByRole('group', { name: new RegExp(`^Line ${n}\\b`) }), save = (page: Page) => page.getByRole('button', { name: 'Save the adjustment' }), NEW = 'New batch (named after this adjustment)';
const choose = async (page: Page, within: Page | ReturnType<typeof line>, label: RegExp, name: string) => { const c = within.getByRole('combobox', { name: label }); await c.click(); await c.fill(name); await page.getByRole('option', { name: new RegExp(name) }).first().click(); };
const fits = async (page: Page, what: string) => { for (const width of [390, 320]) { await page.setViewportSize({ width, height: 844 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}`).toBeLessThanOrEqual(0); await expectAccessible(page); } await page.setViewportSize({ width: 390, height: 844 }); };
async function begin(page: Page, item: string, qty: string) { await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/stock/adjustments/new'); await choose(page, page, /^Place$/, place.name); await page.getByLabel('Reason').fill('Found behind the counter'); await choose(page, line(page), /^Item/, item); await line(page).getByRole('radio', { name: 'In: found' }).check(); await line(page).getByLabel('Quantity', { exact: true }).fill(qty); }
const box = (page: Page) => line(page).getByLabel('Batch', { exact: true });
async function send(page: Page) { await page.getByRole('button', { name: 'Send for approval' }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Send for approval' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByText('This is waiting for someone else’s approval.', { exact: false })).toBeVisible(); }
const DRAFT = /\/stock\/adjustments\/[0-9a-f-]{36}$/;
async function approve(page: Page, url: string) {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/stock/approvals'); const part = page.getByRole('region', { name: 'Adjustments' }); await part.getByRole('row').filter({ has: page.locator(`a[href="${url}"]`) }).getByRole('button', { name: /^Review what .* asked$/ }).click(); await expect(part.getByRole('heading', { level: 3, name: /^Asked by / })).toBeVisible({ timeout: 15_000 }); N('what the approver reads', (await part.innerText()).replace(/\s+/g, ' ').slice(-420));
  await part.getByRole('button', { name: 'Approve and post' }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Approve and post' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByRole('status').filter({ hasText: 'Approved and posted' }).first()).toBeAttached(); await page.goto(url); await expect(page.getByRole('heading', { level: 1, name: /^Adjustment \S+/ })).toBeVisible();
}
const START = { B1: 10, B2: 6, B3: 4 };
test.describe('stores writes', () => { test.use({ storageState: stateFor('stores') });
  test('g1 goods found name their batch and are sent; a new batch is what an unnamed one becomes', async ({ page, request }) => {
    expect(await lots(request)).toEqual(START); await begin(page, items.lot.name, '3'); await expect.poll(async () => (await box(page).locator('option').allInnerTexts()).sort()).toEqual(['B1', 'B2', 'B3', NEW]); await expect(box(page).locator('option:checked')).toHaveText(NEW);
    await box(page).selectOption({ label: 'B1' }); await line(page).getByRole('radio', { name: 'Out: damaged or lost' }).check(); await line(page).getByRole('radio', { name: 'In: found' }).check(); await expect(box(page), 'changing direction forgets the batch').toHaveValue(''); await box(page).selectOption({ label: 'B2' }); await fits(page, 'batch named');
    await save(page).click(); await expect(page).toHaveURL(DRAFT); run.lot = new URL(page.url()).pathname; await expect(page.locator('#main')).toContainText('B2 (3)'); await fits(page, 'the draft'); await page.getByRole('link', { name: 'Edit' }).click(); await expect(box(page).locator('option:checked'), 'an edit keeps the batch').toHaveText('B2'); await page.goto(run.lot); await send(page); expect(await lots(request)).toEqual(START);
    await begin(page, items.lot.name, '2'); await save(page).click(); await expect(page).toHaveURL(DRAFT); run.unnamed = new URL(page.url()).pathname; await send(page);
  });
  test('g2 an item never bought, and one sold out, can be entered as found', async ({ page }) => {
    for (const [k, i] of [['never', items.never], ['gone', items.gone]] as const) { await begin(page, i.name, '2'); await expect(box(page).locator('option')).toHaveText([NEW]); await fits(page, i.sku); await save(page).click(); await expect(page).toHaveURL(DRAFT); run[k] = new URL(page.url()).pathname; N(`${k}, the draft's line`, (await page.getByRole('row').last().innerText()).replace(/\s+/g, ' ')); await fits(page, `${k}, the draft`); await send(page); }
  });
  test.describe('a serialised item', () => { test.use({ expectedStatuses: [422] });
    test('g3 has no batch box; with no serial it is refused, with one it is saved', async ({ page }) => {
      await begin(page, items.bike.name, '1'); await expect(line(page).locator('textarea')).toBeVisible(); await page.waitForTimeout(1000); await expect(box(page)).toHaveCount(0); await save(page).click(); await expect(page.locator('form [aria-invalid="true"], form [role="alert"]').first()).toBeVisible(); await expect(page).toHaveURL(/adjustments\/new/); N('no serial', (await page.locator('.kit-field-error, .kit-form-alert').allInnerTexts()).filter((x) => x !== ''));
      await line(page).locator('textarea').fill(`${S[1]}, CH1${u}`); await line(page).getByLabel('Condition of a found unit').selectOption({ label: 'New' }); await save(page).click(); await expect(page).toHaveURL(DRAFT); run.bike = new URL(page.url()).pathname; await send(page);
    });
  });
});
test.describe('owner decides', () => { test.use({ storageState: stateFor('owner') });
  const numberOf = async (page: Page) => (await page.getByRole('heading', { level: 1 }).innerText()).replace('Adjustment ', '').trim(), at = async (r: APIRequestContext, id: string) => (await read(r, id, place.id)).batches.map((b) => [b.batchNo, Number(b.qty)]);
  test('g4 the named batch rises, and only it', async ({ page, request }) => { await approve(page, run.lot); expect(await lots(request)).toEqual({ B1: 10, B2: 9, B3: 4 }); await expect(page.locator('#main')).toContainText('B2 (3)'); await fits(page, 'posted'); });
  test('g5 with none named, a new batch takes the adjustment’s number and the others stay', async ({ page, request }) => {
    await approve(page, run.unnamed); const n = await numberOf(page); expect(await lots(request)).toEqual({ B1: 10, B2: 9, B3: 4, [n]: 2 }); N('posted, its line', [n, (await page.getByRole('row').last().innerText()).replace(/\s+/g, ' ')]);
    for (const k of ['never', 'gone'] as const) { await approve(page, run[k]); const no = await numberOf(page); expect(await at(request, items[k].id), k).toEqual([[no, 2]]); N(`${k}, posted`, [no, (await page.getByRole('row').last().innerText()).replace(/\s+/g, ' ')]); }
    await approve(page, run.bike); expect(Number((await read(request, items.bike.id, place.id)).position)).toBe(2); await page.goto('/stock/on-hand'); await fits(page, 'on hand');
  });
  test('g6 cancelling takes the same batches down again', async ({ page, request }) => {
    for (const k of ['lot', 'unnamed', 'never'] as const) { await page.goto(run[k]); await page.getByRole('button', { name: 'Cancel it' }).click(); await page.getByRole('dialog').getByLabel('Reason').fill('Found twice'); await page.getByRole('dialog').getByRole('button', { name: 'Cancel it' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByRole('list', { name: 'Where it is' })).toContainText('Cancelled (now)'); }
    expect(await lots(request)).toEqual(START); expect(Number((await read(request, items.never.id, place.id)).position)).toBe(0);
  });
});
