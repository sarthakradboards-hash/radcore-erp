// Test round only, never merged (RAD-278, #1076, D-031): the approver of a count or an adjustment sees each line's batch and value, and it posts at that value. Made-up data.
import { randomInt, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate, quantityString, unitPriceString } from '@radcore/lib-common';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedCompany, seedPerson, seedRole } from './people.ts';
import { openYearFor } from './seed-stock.ts';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';

test.use({ actionTimeout: 20_000 });
test.describe.configure({ mode: 'serial', timeout: 300_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), enc = (o: unknown) => encodeURIComponent(JSON.stringify(o)), MAKER = `Value maker ${u}`;
const N = (what: string, v: unknown) => console.log(`VV ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), money = (s: string) => s.replace(/[^0-9.-]/g, '');
type Cookies = Parameters<typeof changePerson>[1]; type Line = { itemId: string; value: unknown };
let r: APIRequestContext, who: Record<'full' | 'blind' | 'maker', Cookies>, store = '', batch: Record<string, string> = {}; const item: Record<string, string> = {}, ids = { count: '', adjustment: '', free: '' };
const PATH = { count: '/stock/counts', adjustment: '/stock/adjustments', free: '/stock/adjustments' } as const, TABLE = { count: 'Stock counts to approve', adjustment: 'Stock adjustments to approve', free: 'Stock adjustments to approve' } as const, WHY = { count: `Month end ${u}`, adjustment: `Damaged and found ${u}`, free: `Never priced ${u}` } as const;
async function api<T = { id: string }>(method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> { const res = method === 'get' ? await r.get(`/api${path}`, { headers: { 'sec-fetch-site': 'same-origin' } }) : await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(300_000); await seedCompany(); await openYearFor(today); const yes = ['session:read', 'stock:approve', 'stock:read'];
  await seedRole('vv_full', 'E2E value, with cost', [...yes, 'cost:read']); await seedRole('vv_blind', 'E2E value, no cost', yes);
  const cookies = async (role: string, name?: string) => { const a = await apiSignIn(baseURL!, (await seedPerson(role, name === undefined ? {} : { name })).email); return { a, c: (await a.storageState()).cookies }; };
  const full = await cookies('vv_full'), blind = await cookies('vv_blind'), maker = await cookies('admin', MAKER); await full.a.dispose(); await blind.a.dispose(); r = maker.a; who = { full: full.c, blind: blind.c, maker: maker.c };
  const hsn = `95${String(randomInt(0, 1_000_000)).padStart(6, '0')}`; await api('put', '/gst/rates', { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await api('post', '/item-categories', { name: `Value goods ${u}` });
  for (const k of ['lot', 'loose', 'free']) item[k] = (await api('post', '/items', { sku: `VV${k.toUpperCase()}-${u}`, name: `Value ${k} ${u}`, categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
  store = (await api('post', '/stock/locations', { code: `VV-${u}`, name: `Value store ${u}`, kind: 'store' })).id;
  // The lot's average is 1655 / 15 = 110.333333, so a line's value is rounded; its batches came in at 100 and 131.
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL'], max: 1 }), su = new pg.Client({ connectionString: process.env['E2E_SEED_DATABASE_URL'] }); await su.connect();
  try {
    for (const [k, batchNo, qty, rate] of [['lot', 'B1', '10', '100'], ['lot', 'B2', '5', '131'], ['loose', null, '4', '50']] as const) await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(), async (ctx) => { await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: today, ins: [{ itemId: item[k]!, locationId: store, qty: quantityString().parse(qty), rate: unitPriceString().parse(rate), batches: [{ batchNo, qty: quantityString().parse(qty) }] }] }); });
    batch = Object.fromEntries((await su.query('select id, batch_no from radcore.batches where item_id = $1', [item['lot']])).rows.map((b: { id: string; batch_no: string }) => [b.batch_no, b.id]));
  } finally { await app.end(); await su.end(); }
  await new Promise((ok) => setTimeout(ok, 61_500 - (Date.now() % 60_000))); // a count's books are as at its minute
  const lot = { itemId: item['lot'], serials: [] };
  ids.count = (await api('post', PATH.count, { locationId: store, countedAt: new Date().toISOString(), businessDate: today, reason: WHY.count, lines: [{ ...lot, batchId: batch['B1'], qty: '8' }, { ...lot, batchId: batch['B2'], qty: '5' }] })).id;
  ids.adjustment = (await api('post', PATH.adjustment, { locationId: store, businessDate: today, reason: WHY.adjustment, lines: [{ ...lot, direction: 'out', condition: null, qty: '3', batches: [{ batchId: batch['B1'], qty: '2' }, { batchId: batch['B2'], qty: '1' }] }, { itemId: item['loose'], serials: [], direction: 'out', condition: null, qty: '1', batches: [{ batchId: null, qty: '1' }] }] })).id;
  ids.free = (await api('post', PATH.free, { locationId: store, businessDate: today, reason: WHY.free, lines: [{ itemId: item['free'], serials: [], direction: 'in', condition: null, qty: '2', batches: [] }] })).id;
  for (const k of ['count', 'adjustment', 'free'] as const) await api('post', `${PATH[k]}/${ids[k]}/approval`, { id: ids[k] });
});
test.afterAll(async () => { await r?.dispose(); });
const panel = (page: Page) => page.locator('.approvals-panel'), lines = (page: Page) => panel(page).getByRole('table', { name: 'Lines', exact: true });
const cells = async (page: Page) => lines(page).evaluate((t) => { const clean = (e: Element) => e.textContent!.replace(/[\u00a0\s]+/g, ' ').replace(/\u2060/g, '').trim(), heads = [...t.querySelectorAll('thead th')].map(clean); return [...t.querySelectorAll('tbody tr')].map((tr) => Object.fromEntries([...tr.children].map((c, i) => [heads[i]!, clean(c)]))); });
async function review(page: Page, k: keyof typeof ids) { const rows = page.getByRole('table', { name: TABLE[k] }).getByRole('row').filter({ hasText: WHY[k] }); await rows.getByRole('button', { name: /^Review/ }).click(); await expect(lines(page)).toBeVisible(); return cells(page); }
const arrive = async (page: Page, as: keyof typeof who) => { await changePerson(page, who[as]); await page.goto('/approvals'); await expect(page.getByRole('table', { name: TABLE.count }).getByRole('row').filter({ hasText: WHY.count })).toBeVisible(); };
const stored = async (k: keyof typeof ids) => (await api<{ status: string; lines: Line[] }>('get', `${PATH[k]}/${ids[k]}?input=${enc({ id: ids[k] })}`));
const WANT = { count: ['220.67', '0.00'], adjustment: ['331.00', '50.00'] };

test('w1 Review shows every line’s batch and value, and fits', async ({ page }) => {
  await arrive(page, 'full'); const c = await review(page, 'count'); N('count', c); expect(c.map((l) => [l['Batch'], l['Difference'], money(l['Value']!)])).toEqual([['B1', '-2', '220.67'], ['B2', '0', '0.00']]);
  const fits = async (what: string) => { for (const theme of ['light', 'dark']) { await page.evaluate((x) => { document.documentElement.dataset['theme'] = x; }, theme); for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => { const p = document.querySelector('.approvals-panel')!; return [document.documentElement.scrollWidth - document.documentElement.clientWidth, p.scrollWidth - p.clientWidth, ...[...p.querySelectorAll('.kit-table-scroll')].map((t) => t.scrollWidth - t.clientWidth)].every((x) => x <= 0); }), `${what} ${theme} ${width}`).toBe(true); if (width === 1366 || width === 320) await expectAccessible(page); } } await page.setViewportSize({ width: 1366, height: 800 }); };
  await fits('count'); await page.goto('/approvals'); const a = await review(page, 'adjustment'); N('adjustment', a); expect(a.map((l) => [l['Batch'], l['Quantity'], money(l['Value']!)])).toEqual([['B1 (2), B2 (1)', '3', '331.00'], ['No batch named (1)', '1', '50.00']]); await fits('adjustment');
  await page.goto('/approvals'); const f = await review(page, 'free'); N('an item with no cost', f); expect([f[0]!['Batch'], f[0]!['Value']]).toEqual(['', '']);
});
test('w2 an approver without cost:read sees batches and no value, nor in any answer', async ({ page }) => {
  const bodies: string[] = [], waiting: Promise<void>[] = []; page.on('response', (x) => { if (x.url().includes('/api/stock/')) waiting.push(x.text().then((b) => { bodies.push(b); }, () => undefined)); });
  await arrive(page, 'blind'); for (const k of ['count', 'adjustment'] as const) { const l = await review(page, k); N(`${k} without cost`, l); expect(l[0]!['Batch']).toContain('B1'); for (const x of l) expect(x['Value']).not.toMatch(/\d/); await page.goto('/approvals'); }
  await Promise.all(waiting); expect(bodies.length).toBeGreaterThan(1); for (const v of [...WANT.count.slice(0, 1), ...WANT.adjustment]) expect(bodies.filter((b) => b.includes(`"${v}"`)), v).toEqual([]);
});
test('w3 the maker’s own draft shows the same values', async ({ page }) => {
  await changePerson(page, who.maker); for (const k of ['count', 'adjustment'] as const) { await page.goto(`${PATH[k]}/${ids[k]}`); const rows = page.locator('#main table tbody tr'); await expect(rows).toHaveCount(2); for (const [i, v] of WANT[k].entries()) await expect(rows.nth(i)).toContainText(v); }
});
test('w4 approved from Review, each posts at the value shown', async ({ page }) => {
  for (const k of ['count', 'adjustment'] as const) {
    await arrive2(page, k); const shown = (await review(page, k)).map((l) => money(l['Value']!)); expect(shown).toEqual(WANT[k]); await panel(page).getByRole('button', { name: 'Approve', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: WHY[k] })).toHaveCount(0); const after = await stored(k); N(`${k} posted`, after.lines.map((l) => l.value)); expect(after.status).toBe('posted'); expect(after.lines.map((l) => l.value)).toEqual(WANT[k]);
    await page.goto(`${PATH[k]}/${ids[k]}`); for (const [i, v] of WANT[k].entries()) await expect(page.locator('#main table tbody tr').nth(i)).toContainText(v);
  }
});
const arrive2 = async (page: Page, k: 'count' | 'adjustment') => { await changePerson(page, who.full); await page.goto('/approvals'); await expect(page.getByRole('row').filter({ hasText: WHY[k] })).toBeVisible(); };
