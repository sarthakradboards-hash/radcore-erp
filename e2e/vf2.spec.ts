// Test round only, never merged (RAD-278, #1308): batches filled oldest first, and what a count writes off. Made-up data.
import { randomUUID } from 'node:crypto';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';
import { expect, test } from './fixtures.ts';
import { btn, call, earlier, enc, main, open, seedSales, sql, today } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ actionTimeout: 15_000, storageState: stateFor('admin') });
test.describe.configure({ timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`OC6 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
async function pick(page: Page, label: RegExp, text: string, within: Locator | Page = page) { const c = within.getByRole('combobox', { name: label }); await c.click(); await c.fill(text); await page.getByRole('option').filter({ hasText: text }).first().click(); }
/** One batch of an item into a place, by name and day. */
async function receive(itemId: string, locationId: string, batchNo: string | null, qty: string, day: string) {
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL']!, max: 1 });
  try {
    await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(), (ctx) =>
      postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: day, ins: [{ itemId, locationId, qty: quantityString().parse(qty), rate: unitPriceString().parse('500'), batches: [{ batchNo, qty: quantityString().parse(qty) }] }] }));
  } finally { await app.end(); }
}
let s: Awaited<ReturnType<typeof seedSales>>, worker = '', second = '';
const PLACE = () => `Bhiwandi central warehouse and returns processing store ${s.u}`;
// The newest batch is named to sort first (A1), so filling by name or by order typed would show.
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); s = await seedSales(browser, baseURL!);
  await receive(s.itemId, s.locationId, 'A1', '10', today); second = `Second store ${s.u}`;
  const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }); worker = `Nashik sheet metal and fabrication works ${s.u}`;
  const { id: partyId } = await call<{ id: string }>(c.request, 'post', '/parties', { name: worker, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '9 Works Lane', addressLine2: null, city: 'Pune', pincode: '411026' });
  await call(c.request, 'post', '/stock/locations', { code: `JW-${s.u}`, name: `Out at the works ${s.u}`, kind: 'job_work', partyId }); const { id: there } = await call<{ id: string }>(c.request, 'post', '/stock/locations', { code: `SS-${s.u}`, name: second, kind: 'store' }); await receive(s.itemId, there, 'C1', '7', today); await c.close();
});
const held = async (page: Page) => (await call<{ batches: { batchNo: string | null; qty: string }[] }>(page.request, 'get', `/stock/on-hand?input=${enc({ itemId: s.itemId, locationId: s.locationId, limit: 50 })}`)).batches.map((b) => [b.batchNo, Number(b.qty)] as const);
const boxes = async (within: Locator) => { const all = within.getByLabel(/^From batch/); const out: [string, string][] = []; for (let i = 0; i < await all.count(); i++) out.push([await all.nth(i).evaluate((e) => (e as HTMLInputElement).labels![0]!.textContent ?? ''), await all.nth(i).inputValue()]); return out; };
const values = async (w: Locator) => (await boxes(w)).map((x) => x[1]);


test('job work: item A, then B, then A again, and a changed quantity', async ({ page }) => {
  const cat = String((await sql('select category_id as id from radcore.items where id = $1', [s.itemId]))[0]!['id']); const b = (await call<{ id: string }>(page.request, 'post', '/items', { sku: `BB-${s.u}`, name: `Brake lever ${s.u}`, categoryId: cat, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '50' })).id; await receive(b, s.locationId, 'Z9', '4', earlier); await receive(b, s.locationId, 'Y1', '6', today);
  await open(page, '/stock/job-work/new'); await page.getByLabel('Sent from', { exact: true }).selectOption({ label: PLACE() }); await pick(page, /^Job worker/, worker); const one = page.getByRole('group', { name: /^Line 1\b/ }), qty = one.getByLabel('Quantity', { exact: true }); const old = (await held(page))[0]![1];
  const want = async (v: string[], why: string) => { await expect.soft.poll(() => values(one), { message: why }).toEqual(v); say(why, await boxes(one)); };
  await pick(page, /^Item/, `OD-${s.u}`, one); await qty.fill('5'); await want(['5', ''], 'item A, 5'); await pick(page, /^Item/, `BB-${s.u}`, one); await want(['4', '1'], 'item B, 5'); await pick(page, /^Item/, `OD-${s.u}`, one); await want(['5', ''], 'back to A, 5'); await qty.fill(String(old + 2)); await want([String(old), '2'], 'A, a changed quantity');
  await btn(page, 'Send and number it').click(); await page.waitForURL(/\/stock\/job-work\/[0-9a-f-]{36}$/, { timeout: 20_000 }).catch(() => undefined); say('sent', { url: new URL(page.url()).pathname.slice(0, 20), alerts: await page.getByRole('alert').allInnerTexts(), batches: (await main(page).innerText()).match(/[AB]1 \([^)]*\)/g) }); await expect.soft(main(page)).toContainText(`B1 (${old}), A1 (2)`);
});

test('a count that leaves out goods with no batch says so', async ({ page }) => {
  const cat = String((await sql('select category_id as id from radcore.items where id = $1', [s.itemId]))[0]!['id']); const n = (await call<{ id: string }>(page.request, 'post', '/items', { sku: `NB-${s.u}`, name: `Loose bolts ${s.u}`, categoryId: cat, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '5' })).id; await receive(n, s.locationId, 'N1', '5', today); await receive(n, s.locationId, null, '3', today);
  const batch = String((await sql('select id from radcore.batches where item_id = $1', [n]))[0]!['id']); const { id } = await call<{ id: string }>(page.request, 'post', '/stock/counts', { locationId: s.locationId, countedAt: new Date().toISOString(), businessDate: today, reason: 'E2E: loose', lines: [{ itemId: n, batchId: batch, qty: '5', serials: [] }] });
  await open(page, `/stock/counts/${id}`); await btn(page, 'Send for approval').click(); const list = await page.getByRole('dialog').getByRole('listitem').allInnerTexts(); say('no batch: the window', list); expect.soft(list).toEqual([`Loose bolts ${s.u}, goods with no batch: 3 in the books`]);
});
