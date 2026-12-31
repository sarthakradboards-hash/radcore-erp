// Test round only, never merged (radcore-erp#1019): where rejected goods go, asked at QC and only when something is rejected. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, btn, call, focused, main, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase();
const tag = () => randomUUID().slice(0, 6).toUpperCase();
const say = (what: string, v: unknown) => console.log(`O1019 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const STORE = `R store ${u}`, REJECTS = `R rejects ${u}`, OTHER = `R rejects two ${u}`;
let api: APIRequestContext;
let itemA = '', itemB = '', store = '', rejects = '', other = '', supplierId = '';
const place = async (name: string, kind: string) => (await call<{ id: string }>(api, 'post', '/stock/locations', { code: `R${tag()}`, name, kind })).id;

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(240_000);
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `R setup ${u}` })).email); await openYearFor(today);
  await call(api, 'put', '/gst/rates', { hsn: '73181600', effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const goods = await call<{ id: string }>(api, 'post', '/item-categories', { name: `R goods ${u}` });
  const item = async (k: string) => (await call<{ id: string }>(api, 'post', '/items', { sku: `R${k}-${u}`, name: `R part ${k} ${u}`, categoryId: goods.id, hsn: '73181600', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' })).id;
  itemA = await item('A'); itemB = await item('B'); store = await place(STORE, 'store'); rejects = await place(REJECTS, 'rejected'); other = await place(OTHER, 'rejected');
  supplierId = (await call<{ id: string }>(api, 'post', '/parties', { name: `R supplier ${u}`, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
});
test.afterAll(async () => { await api?.dispose(); });

type Line = { itemId: string; qty: number; rate: string };
/** A placed order of these lines, on its own. */
async function ordered(browser: Browser, baseURL: string, lines: Line[]) {
  const { id } = await call<{ id: string }>(api, 'post', '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null, lines: lines.map((l) => ({ itemId: l.itemId, qty: `${l.qty}.000`, rate: l.rate })) });
  const asked = await call<{ approvalId: string | null; versionHash: string | null }>(api, 'post', `/purchasing/orders/${id}/place`, {});
  if (asked.approvalId !== null) { const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL }); await call(owner.request, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash }); await owner.close(); }
  return { id, lines: (await call<{ lines: { id: string }[] }>(api, 'get', `/purchasing/orders/${id}`)).lines.map((l) => l.id) };
}
/** An arrival of the whole order, waiting for QC; `old` is one saved before this change, with its rejects place. */
async function arrived(browser: Browser, baseURL: string, lines: Line[], old?: string) {
  const o = await ordered(browser, baseURL, lines); const { id } = await call<{ id: string }>(api, 'post', '/purchasing/receipts', { orderId: o.id, businessDate: today, locationId: store, ...(old === undefined ? {} : { rejectsLocationId: old }), supplierRef: null, notes: null, lines: o.lines.map((orderLineId, i) => ({ orderLineId, received: `${lines[i]!.qty}.000` })) });
  return { id, orderId: o.id, lineIds: (await call<{ lines: { id: string }[] }>(api, 'get', `/purchasing/receipts/${id}`)).lines.map((l) => l.id) };
}
/** What came in on this receipt, place by place, straight from the stock ledger. */
const moved = async (id: string) => (await sql(`select l.name place, i.name item, m.direction, m.qty::numeric(18, 0)::text qty, m.value::numeric(18, 2)::text v from radcore.stock_movements m join radcore.locations l on l.id = m.location_id join radcore.items i on i.id = m.item_id where m.source_id = $1 order by i.name, l.name`, [id])).map((r) => `${String(r['item']).slice(0, 8)} ${r['place'] === STORE ? 'store' : r['place'] === REJECTS ? 'rejects' : r['place'] === OTHER ? 'other' : r['place']} ${r['direction']} ${r['qty']} ${r['v']}`);
const head = async (id: string) => (await sql('select status, rejects_location_id r, value::numeric(18, 2)::text v from radcore.goods_receipts where id = $1', [id]))[0]!;
const where = (p: Page) => p.getByLabel('Rejected goods go to');
const line = (p: Page, n: number) => p.getByRole('group', { name: new RegExp(`^Line ${n}: `) });
const rejected = (p: Page, n = 1) => line(p, n).getByLabel('Rejected', { exact: true }), accepted = (p: Page, n = 1) => line(p, n).getByLabel('Accepted', { exact: true }), why = (p: Page, n = 1) => line(p, n).getByLabel('Why anything was rejected');
const fact = (p: Page, term: string) => main(p).locator(`dt:text-is("${term}") + dd`).first();
const qc = async (p: Page, id: string) => { await p.goto(`/purchases/receipts/${id}/qc`); await expect(btn(p, 'Validate')).toBeVisible(); };
const passed = async (p: Page, id: string) => { await btn(p, 'Validate').click(); await expect(p).toHaveURL(new RegExp(`/purchases/receipts/${id}\\?validated=.+$`)); await expect(p.getByRole('heading', { level: 1 })).toHaveText(/^Goods receipt \S+/); };
const SAY = 'Say where the rejected goods go.';
const wrong = (p: Page) => p.evaluate(() => {
  const out: string[] = [], over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const name = (e: Element) => `${e.tagName} "${(e.textContent ?? '').trim().slice(0, 40)}"`;
  for (const b of document.querySelectorAll('.kit-table-scroll')) if (b.scrollWidth > b.clientWidth + 1) out.push(`a table swipes sideways ${b.scrollWidth}/${b.clientWidth}`);
  const root = document.querySelector('[role=dialog]') ?? document.querySelector('#main')!, edge = root.getBoundingClientRect();
  const leaf = [...root.querySelectorAll<HTMLElement>('td, th, dd, dt, button, input, select, a, legend, label, .to-pay-line > span')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.closest('.visually-hidden') === null && getComputedStyle(e).clipPath === 'none' && (e.closest('thead') === null || getComputedStyle(e.closest('thead')!).clipPath === 'none') && getComputedStyle(e).visibility !== 'hidden'; });
  for (const e of leaf) { const g = document.createRange(); g.selectNodeContents(e); const q = g.getBoundingClientRect(), r = e.getBoundingClientRect(); if (r.right > edge.right + 1 || q.right > edge.right + 1) out.push(`${name(e)} goes past the edge`);
    if (e.matches('input:not([type=date], [role=combobox]), select, button') && e.scrollWidth > e.clientWidth + 2) out.push(`${name(e)} ${(e as HTMLInputElement).value ?? ''} cut off ${e.scrollWidth}/${e.clientWidth}`);
    // A sum or a date is never broken over two lines.
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n !== null; n = w.nextNode()) for (const m of (n.textContent ?? '').matchAll(/₹[\d,.]+|\d\d-\d\d-\d{4}/g)) { g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); if (new Set([...g.getClientRects()].map((c) => Math.round(c.top))).size > 1) out.push(`${m[0]} is broken in ${name(e)}`); } }
  for (const e of document.querySelectorAll<HTMLElement>('#main td')) { const q = e.getBoundingClientRect(), n = (e.textContent ?? '').trim().length; if (n > 6 && q.height > 130 && q.width < 150 && document.querySelector('[role=dialog]') === null) out.push(`${name(e)} squeezed to ${Math.round(q.width)} wide, ${Math.round(q.height)} tall`); }
  return [...new Set(out)];
});

test('1019-1 received and passed with no rejects place at all: never asked, None on the page, all of it in the store', async ({ page, browser, baseURL }) => {
  const o = await ordered(browser, baseURL!, [{ itemId: itemA, qty: 3, rate: '1000.00' }]); await page.goto(`/purchases/receipts/new?orderId=${o.id}`); await expect(line(page, 1).getByLabel('Received')).toHaveValue('3'); await expect(where(page)).toHaveCount(0); await expect(main(page)).not.toContainText(/reject/i);
  await btn(page, 'Save the arrival').click(); await expect(page.getByLabel('Accepted goods go to')).toHaveAttribute('aria-invalid', 'true'); await page.getByLabel('Accepted goods go to').selectOption({ label: STORE }); await btn(page, 'Save the arrival').click(); await expect(page).toHaveURL(/\/purchases\/receipts\/[0-9a-f-]{36}$/); const id = new URL(page.url()).pathname.split('/').at(-1)!;
  await expect(fact(page, 'Rejected goods go to')).toHaveText('None'); await page.getByRole('link', { name: 'Change the arrival' }).click(); await expect(btn(page, 'Save the arrival')).toBeVisible(); await expect(where(page)).toHaveCount(0); await btn(page, 'Save the arrival').click(); await expect(page).toHaveURL(new RegExp(`${id}$`));
  await qc(page, id); await expect(where(page)).toHaveCount(0); await expect(main(page)).toContainText('Received'); await passed(page, id); await expect(fact(page, 'Rejected goods go to')).toHaveText('None');
  expect(await head(id)).toEqual({ status: 'posted', r: null, v: '3000.00' }); expect(await moved(id)).toEqual(['R part A store in 3 3000.00']); await page.goto('/purchases/receipts'); await expect(main(page)).not.toContainText(/null|undefined/); say('the list', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 300));
});
test('1019-2 one of three rejected: the box comes, is required, goes and comes back; the goods and their value are where they were sent', async ({ page, browser, baseURL }) => {
  const r = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 3, rate: '1000.00' }]); await qc(page, r.id); await expect(where(page)).toHaveCount(0);
  const seen: Record<string, number> = {}; for (const v of ['0', '0.000', 'abc', '-1', '1.2345', ' ', ' 1', '1 ', '1']) { await rejected(page).fill(v); await page.waitForTimeout(100); seen[v] = await where(page).count(); } say('the box, by what is typed under Rejected', seen); expect(seen).toMatchObject({ '0': 0, '0.000': 0, abc: 0, '-1': 0, ' ': 0, ' 1': 1, '1 ': 1, '1': 1 }); await expect(rejected(page), 'the cursor stays').toBeFocused();
  await accepted(page).fill('2'); const places = await where(page).locator('option').allInnerTexts(); say('the places offered', places.filter((x) => x.includes(u) || x.includes('Choose'))); expect(places).toContain(REJECTS); expect(places).toContain(OTHER); expect(places).not.toContain(STORE); await expect(where(page)).toHaveValue('');
  await btn(page, 'Validate').click(); await expect(why(page)).toHaveAttribute('aria-invalid', 'true'); await expect(where(page), 'both said at the first press').toHaveAttribute('aria-invalid', 'true'); await expect(where(page)).toHaveAccessibleDescription(new RegExp(SAY)); await expect(why(page)).toBeFocused(); await expect(where(page)).toHaveAttribute('aria-required', 'true'); await why(page).fill('Dented'); await btn(page, 'Validate').click(); await expect(where(page)).toHaveAttribute('aria-invalid', 'true'); await expect(where(page)).toHaveAccessibleDescription(new RegExp(SAY)); await expect(where(page)).toBeFocused(); expect((await head(r.id))['status']).toBe('draft');
  await where(page).selectOption({ label: OTHER }); await rejected(page).fill(''); await expect(where(page)).toHaveCount(0); await rejected(page).fill('1'); say('the place after the box went and came back', await where(page).evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]!.text)); await where(page).selectOption({ label: REJECTS });
  await passed(page, r.id); await expect(fact(page, 'Rejected goods go to')).toHaveText(REJECTS); expect(await head(r.id)).toEqual({ status: 'posted', r: rejects, v: '3000.00' }); expect(await moved(r.id)).toEqual(['R part A rejects in 1 1000.00', 'R part A store in 2 2000.00']);
});
test('1019-3 a place chosen, then nothing rejected after all: it posts and none is kept', async ({ page, browser, baseURL }) => {
  const r = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 2, rate: '1000.00' }]); await qc(page, r.id); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented'); await where(page).selectOption({ label: REJECTS }); await accepted(page).fill('2'); await rejected(page).fill('0'); await expect(where(page)).toHaveCount(0); await why(page).fill('');
  await passed(page, r.id); await expect(fact(page, 'Rejected goods go to')).toHaveText('None'); expect(await head(r.id)).toEqual({ status: 'posted', r: null, v: '2000.00' }); expect(await moved(r.id)).toEqual(['R part A store in 2 2000.00']);
});
test('1019-4 an old draft with its place: kept when changed, already chosen at QC, changed there, and kept when nothing is rejected', async ({ page, browser, baseURL }) => {
  const one: Line[] = [{ itemId: itemA, qty: 2, rate: '1000.00' }], a = await arrived(browser, baseURL!, one, rejects), b = await arrived(browser, baseURL!, one, rejects), c = await arrived(browser, baseURL!, one, rejects);
  await page.goto(`/purchases/receipts/${a.id}`); await expect(fact(page, 'Rejected goods go to')).toHaveText(REJECTS); await page.getByRole('link', { name: 'Change the arrival' }).click(); await page.getByLabel(/^Supplier’s challan/).fill('DC-1'); await btn(page, 'Save the arrival').click(); await expect(page).toHaveURL(new RegExp(`${a.id}$`)); await expect(fact(page, 'Rejected goods go to')).toHaveText(REJECTS); await expect(main(page)).toContainText('DC-1');
  await qc(page, a.id); await expect(where(page)).toHaveCount(0); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented'); await expect(where(page).locator('option:checked')).toHaveText(REJECTS); await passed(page, a.id); expect(await moved(a.id)).toEqual(['R part A rejects in 1 1000.00', 'R part A store in 1 1000.00']);
  await qc(page, b.id); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented'); await where(page).selectOption({ label: OTHER }); await passed(page, b.id); await expect(fact(page, 'Rejected goods go to')).toHaveText(OTHER); expect((await head(b.id))['r']).toBe(other); expect(await moved(b.id)).toEqual(['R part A other in 1 1000.00', 'R part A store in 1 1000.00']);
  await qc(page, c.id); await passed(page, c.id); await expect(fact(page, 'Rejected goods go to')).toHaveText(REJECTS); expect(await moved(c.id)).toEqual(['R part A store in 2 2000.00']);
});
test('1019-5 two lines and two batches: asked once, for whichever is rejected; pressed twice, posted once', async ({ page, browser, baseURL }) => {
  const r = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 2, rate: '1000.00' }, { itemId: itemB, qty: 5, rate: '200.00' }]); await qc(page, r.id); const l = line(page, 2); await accepted(page, 2).fill('3'); await l.getByRole('button', { name: 'Add a batch' }).click();
  const second = l.getByRole('group', { name: /^Batch 2/ }); await second.getByLabel(/^Supplier’s batch number/).fill('B-2'); await second.getByLabel('Accepted', { exact: true }).fill('1'); await expect(where(page)).toHaveCount(0); await second.getByLabel('Rejected', { exact: true }).fill('1'); await expect(where(page)).toHaveCount(1);
  await why(page, 2).fill('Scratched'); await where(page).selectOption({ label: REJECTS }); await btn(page, 'Validate').evaluate((e: HTMLElement) => { e.click(); e.click(); setTimeout(() => e.click(), 60); }); await expect(page).toHaveURL(new RegExp(`${r.id}\\?validated=.+$`));
  const m = await moved(r.id); say('two lines', m); const all = await sql(`select l.name = $2 good, sum(m.qty)::numeric(18, 0)::text q, sum(m.value)::numeric(18, 2)::text v from radcore.stock_movements m join radcore.locations l on l.id = m.location_id where m.source_id = $1 group by 1 order by 1`, [r.id, STORE]); expect(all).toEqual([{ good: false, q: '1', v: '200.00' }, { good: true, q: '6', v: '2800.00' }]); expect((await head(r.id))['v']).toBe('3000.00');
});
test.describe('1019 refusals', () => { test.use({ expectedStatuses: [400, 409, 422] });
test('1019-6 sent past the form: no place, a store, a place that isn’t there; a place switched off since', async ({ page, browser, baseURL }) => {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`, one: Line[] = [{ itemId: itemA, qty: 2, rate: '1000.00' }], r = await arrived(browser, baseURL!, one);
  const post = async (extra: object) => { const res = await api.post(`/api/purchasing/receipts/${r.id}/post`, { data: { lines: [{ lineId: r.lineIds[0], batches: [{ batchNo: null, accepted: '1.000', rejected: '1.000' }], rejectReason: 'Dented', serials: [] }], ...extra }, headers: { 'idempotency-key': randomUUID(), origin } }); return [res.status(), ((await res.json()) as { code?: string }).code]; };
  const got = { none: await post({}), store: await post({ rejectsLocationId: store }), nowhere: await post({ rejectsLocationId: randomUUID() }) }; say('past the form', got); expect(got.none[1]).toBe('rejects_place_required'); expect(got.store[1]).toBe('not_a_rejects_place'); expect(Number(got.nowhere[0])).toBeLessThan(500); expect((await head(r.id))['status']).toBe('draft'); expect(await moved(r.id)).toEqual([]);
  const gone = await place(`R gone ${tag()}`, 'rejected'), d = await arrived(browser, baseURL!, one, gone), e = await arrived(browser, baseURL!, one, gone); await call(api, 'patch' as 'post', `/stock/locations/${gone}`, { active: false }).catch(() => sql('update radcore.locations set active = false where id = $1', [gone]));
  await qc(page, d.id); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented'); { const shown = await where(page).evaluate((x) => (x as HTMLSelectElement).selectedOptions[0]!.text); say('a place switched off, in the box', shown); expect(shown).toMatch(/^R gone \S+ \(switched off\)$/); } await btn(page, 'Validate').click(); await page.waitForTimeout(2500); say('validated with it', [page.url().replace(/.*receipts/, ''), await main(page).locator('.kit-field-error, .kit-form-alert').allInnerTexts()]);
  if (page.url().endsWith('/qc')) { await where(page).selectOption({ label: REJECTS }); await passed(page, d.id); expect(await moved(d.id)).toEqual(['R part A rejects in 1 1000.00', 'R part A store in 1 1000.00']); }
  await qc(page, e.id); await passed(page, e.id); expect(await moved(e.id)).toEqual(['R part A store in 2 2000.00']);
});
});
test('1019-7 at 1366, 768, 390 and 320, light and dark, and with the keyboard alone', async ({ page, browser, baseURL }) => {
  const r = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 2, rate: '1000.00' }]), found: string[] = [];
  await qc(page, r.id); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented'); await btn(page, 'Validate').click(); await expect(where(page)).toHaveAttribute('aria-invalid', 'true');
  for (const theme of ['light', 'dark']) { await page.evaluate((x) => { localStorage.setItem('radcore-theme', x); document.documentElement.dataset['theme'] = x; }, theme); for (const [w, h] of [[1366, 768], [768, 1024], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(300); for (const x of await wrong(page)) found.push(`${theme} ${w}: ${x}`); await expectAccessible(page); const q = (await where(page).boundingBox())!; if (theme === 'light') say(`the box at ${w}`, q); if (q.width < 120 || q.height < 24) found.push(`${w}: a box of ${q.width}x${q.height}`); } }
  await page.goto(`/purchases/receipts/${r.id}`); for (const w of [1366, 390, 320]) { await page.setViewportSize({ width: w, height: 740 }); await page.waitForTimeout(200); for (const x of await wrong(page)) found.push(`receipt ${w}: ${x}`); await expectAccessible(page); } expect(found).toEqual([]);
  await qc(page, r.id); await accepted(page).focus(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type('1'); await page.keyboard.press('Tab'); await expect(rejected(page)).toBeFocused(); await page.keyboard.type('1'); const path: string[] = [];
  for (let i = 0; i < 6 && !(await where(page).evaluate((e) => e === document.activeElement)); i++) { await page.keyboard.press('Tab'); if (await why(page).evaluate((e) => e === document.activeElement)) await page.keyboard.type('Dented'); path.push(await focused(page)); } say('tabbing from Rejected', path); await expect(where(page)).toBeFocused();
  await page.keyboard.type('R rejects'); await expect(where(page)).not.toHaveValue(''); await page.keyboard.press('Tab'); await expect(btn(page, 'Validate')).toBeFocused(); await page.keyboard.press('Enter'); await expect(page).toHaveURL(new RegExp(`${r.id}\\?validated=.+$`)); expect((await moved(r.id)).length).toBe(2);
});
test.describe('1019 rights', () => { test.use({ storageState: { cookies: [], origins: [] }, expectedStatuses: [403] });
test('1019-8 someone who does QC but may not read the places', async ({ page, browser, baseURL }) => {
  const k = u.toLowerCase().replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!), r = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 2, rate: '1000.00' }]);
  await seedRole(`r_qc_${k}`, `r_qc_${k}`, ['session:read', 'purchasing:read', 'inward:qc', 'items:read']); const { api: theirs } = await as(page, baseURL!, `r_qc_${k}`); await page.goto(`/purchases/receipts/${r.id}/qc`); await expect(btn(page, 'Validate')).toBeVisible({ timeout: 30_000 });
  await accepted(page).fill('1'); await rejected(page).fill('1'); say('the box without locations:read', [await where(page).locator('option').allInnerTexts(), (await main(page).innerText()).replace(/\s+/g, ' ').slice(-400)]); await expect(main(page).getByRole('alert').filter({ hasText: 'You can’t see the places, so rejected goods can’t be recorded by you: ask an administrator for access to them.' })).toBeVisible(); for (const [w, h] of [[1366, 768], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); expect(await wrong(page), `${w}`).toEqual([]); await expectAccessible(page); } await rejected(page).fill('0'); await accepted(page).fill('2'); await passed(page, r.id); await theirs.dispose();
  const d = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 2, rate: '1000.00' }], rejects); await page.goto(`/purchases/receipts/${d.id}/qc`); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented');
  say('a draft that has its place, for someone who can’t see places', [await where(page).evaluate((x) => (x as HTMLSelectElement).selectedOptions[0]!.text), await main(page).getByRole('alert').allInnerTexts()]); await expect(main(page)).not.toContainText('You can’t see the places'); await passed(page, d.id); expect(await moved(d.id)).toEqual(['R part A rejects in 1 1000.00', 'R part A store in 1 1000.00']);
});
});
test.describe('1019 a failed read', () => { test.use({ expectedStatuses: [503] });
test('1019-9 the places can’t be read just now: said, tried again, and chosen', async ({ page, browser, baseURL }) => {
  const r = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 2, rate: '1000.00' }]), at = (url: URL) => url.pathname === '/api/stock/locations';
  await page.route(at, (q) => q.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Try later', issues: [], requestId: randomUUID() }) }));
  await page.goto(`/purchases/receipts/${r.id}/qc`); await expect(btn(page, 'Validate')).toBeVisible({ timeout: 60_000 }); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented'); await expect(btn(page, 'Try again')).toBeVisible(); say('a failed read says', await main(page).getByRole('alert').allInnerTexts()); await expect(main(page)).not.toContainText('You can’t see the places'); await expectAccessible(page);
  await page.unroute(at); await btn(page, 'Try again').click(); await expect(where(page).locator('option').filter({ hasText: REJECTS })).toHaveCount(1, { timeout: 15_000 }); say('after Try again', [await rejected(page).inputValue(), await why(page).inputValue(), await focused(page)]); await expect(rejected(page)).toHaveValue('1'); await expect(why(page)).toHaveValue('Dented'); await expect(btn(page, 'Try again')).toHaveCount(0);
  await where(page).selectOption({ label: REJECTS }); await passed(page, r.id); expect(await moved(r.id)).toEqual(['R part A rejects in 1 1000.00', 'R part A store in 1 1000.00']);
  // An old draft with its place: the place stays chosen through a failed read and the next try.
  const d = await arrived(browser, baseURL!, [{ itemId: itemA, qty: 2, rate: '1000.00' }], rejects); await page.route(at, (q) => q.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Try later', issues: [], requestId: randomUUID() }) }));
  await page.goto(`/purchases/receipts/${d.id}/qc`); await expect(btn(page, 'Validate')).toBeVisible({ timeout: 60_000 }); await accepted(page).fill('1'); await rejected(page).fill('1'); await why(page).fill('Dented'); await expect(where(page).locator('option:checked')).toHaveText(REJECTS); await btn(page, 'Try again').click(); await page.waitForTimeout(300); await expect(rejected(page), 'while it tries').toHaveValue('1');
  await expect(btn(page, 'Try again')).toBeVisible({ timeout: 60_000 }); await page.unroute(at); await btn(page, 'Try again').click(); await expect(btn(page, 'Try again')).toHaveCount(0); await expect(where(page).locator('option').filter({ hasText: OTHER })).toHaveCount(1, { timeout: 15_000 }); await expect(where(page).locator('option:checked')).toHaveText(REJECTS); await passed(page, d.id); expect(await moved(d.id)).toEqual(['R part A rejects in 1 1000.00', 'R part A store in 1 1000.00']);
});
});
test.describe('1019 the arrival form', () => { test.use({ expectedStatuses: [503] });
test('1019-10 an arrival whose places can’t be read just now: said, tried again, and what was typed is kept, new and edited', async ({ page, browser, baseURL }) => {
  const o = await ordered(browser, baseURL!, [{ itemId: itemA, qty: 3, rate: '1000.00' }]), at = (url: URL) => url.pathname === '/api/stock/locations', put = () => page.getByLabel('Accepted goods go to'), got = () => line(page, 1).getByLabel('Received'), ref = () => page.getByLabel(/^Supplier’s challan/);
  const fail = () => page.route(at, (q) => q.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Try later', issues: [], requestId: randomUUID() }) }));
  await fail(); await page.goto(`/purchases/receipts/new?orderId=${o.id}`); await expect(btn(page, 'Try again')).toBeVisible({ timeout: 60_000 }); await expect(got()).toHaveValue('3'); await got().fill('2'); await ref().fill('DC-9'); say('the arrival form, places not read', await main(page).getByRole('alert').allInnerTexts());
  for (const [w, h] of [[1366, 768], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); expect(await wrong(page), `${w}`).toEqual([]); await expectAccessible(page); }
  await page.unroute(at); await btn(page, 'Try again').click(); await expect(btn(page, 'Try again')).toHaveCount(0); await expect(put().locator('option').filter({ hasText: STORE })).toHaveCount(1, { timeout: 15_000 }); await expect(got()).toHaveValue('2'); await expect(ref()).toHaveValue('DC-9'); await put().selectOption({ label: STORE }); await btn(page, 'Save the arrival').click(); await expect(page).toHaveURL(/\/purchases\/receipts\/[0-9a-f-]{36}$/); const id = new URL(page.url()).pathname.split('/').at(-1)!;
  await fail(); await page.goto(`/purchases/receipts/${id}/edit`); await expect(btn(page, 'Try again')).toBeVisible({ timeout: 60_000 }); await ref().fill('DC-10'); say('the edit form, places not read: its place', await put().evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]!.text)); await page.unroute(at); await btn(page, 'Try again').click(); await expect(put().locator('option:checked')).toHaveText(STORE, { timeout: 15_000 }); await expect(ref()).toHaveValue('DC-10'); await btn(page, 'Save the arrival').click(); await expect(page).toHaveURL(new RegExp(`${id}$`)); await expect(main(page)).toContainText('DC-10'); await expect(fact(page, 'Accepted goods go to')).toHaveText(STORE);
});
});
