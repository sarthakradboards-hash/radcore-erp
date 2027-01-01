// Test round only, never merged (RAD-278, #1080, D-086): two people have the same order open; the second save is refused, says why, and keeps what was typed. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

// `page` is the second person (admin); `first` is the owner, whose save lands before.
test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [409, 422] });
test.describe.configure({ mode: 'default', timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), A = `Stale part ${u}`, B = `Stale extra ${u}`, SAYS = 'Someone changed this after you opened it. Reload to see it.';
const id = { a: '', b: '', party: '' }; let owner: BrowserContext, first: Page;
const N = (what: string, v: unknown) => console.log(`VT ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
type Order = { status: string; notes: string | null; lines: { itemId: string; qty: string }[] };
const saved = async (r: APIRequestContext, o: string) => { const x = await get<Order>(r, `/sales/orders/${o}`, { id: o }); return [x.status, x.notes, x.lines.map((l) => Number(l.qty))]; };
const make = async (r: APIRequestContext, confirm: boolean) => { const o = (await post(r, 'post', '/sales/orders', { partyId: id.party, businessDate: today, notes: 'as made', lines: [{ itemId: id.a, qty: '1', rate: '1000.00', discountPercent: '0' }] })).id; if (confirm) await post(r, 'post', `/sales/orders/${o}/confirm`, { id: o }); return o; };
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }); first = await owner.newPage(); first.setDefaultTimeout(20_000); const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = admin.request, o = owner.request;
  try {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `Stale goods ${u}` });
    for (const [k, name] of [['a', A], ['b', B]] as const) id[k] = (await post(r, 'post', '/items', { sku: `VT${k.toUpperCase()}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' })).id;
    id.party = (await post(r, 'post', '/parties', { name: `Stale dealer ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    await post(r, 'put', `/parties/${id.party}/credit`, { id: id.party, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
    const list = await post<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Stale list ${u}`, taxInclusive: false }); await post(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: id.a, rate: '1000.00' }, { itemId: id.b, rate: '1000.00' }] }); await post(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const ask = (await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/price-list', { filter: {}, limit: 100 })).items.find((p) => p.recordId === list.draftId)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/price-list/${ask}`, { id: ask });
    await post(o, 'post', `/approvals/price-list/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); await post(o, 'put', `/sales/party-price-lists/${id.party}`, { partyId: id.party, priceListId: list.id, reason: 'E2E: price list' });
  } finally { await admin.close(); }
});
test.afterAll(async () => { await owner?.close(); });
const line = (page: Page, n: number) => page.getByRole('group', { name: `Line ${n}`, exact: true }), notes = (page: Page) => page.getByLabel('Notes', { exact: true }), qty = (page: Page, n = 1) => line(page, n).getByLabel('Quantity'), save = (page: Page) => page.getByRole('button', { name: 'Save the order' });
const open = async (page: Page, o: string) => { await page.goto(`/sales/orders/${o}/edit`); await expect(page.getByRole('heading', { level: 1, name: 'Edit the order' })).toBeVisible(); await expect(line(page, 1).getByRole('combobox', { name: /^Item/ })).toHaveValue(A); };
const landed = async (page: Page, o: string) => { await expect(page).toHaveURL(new RegExp(`/sales/orders/${o}$`)); };
const refused = async (page: Page, o: string) => { await expect(page.getByText(SAYS).filter({ visible: true }).first()).toBeVisible(); await expect(page).toHaveURL(new RegExp(`/sales/orders/${o}/edit$`)); };

for (const confirmed of [false, true]) test(`a${confirmed ? 2 : 1} ${confirmed ? 'a confirmed order' : 'a draft'}: the second save is refused, nothing typed is lost, and after a reload it saves`, async ({ page, request }) => {
  const o = await make(request, confirmed); await open(first, o); await open(page, o);
  await notes(first).fill('the first person’s'); await qty(first).fill('2'); await save(first).click(); await landed(first, o); const kept = await saved(request, o); N('after the first save', kept); expect(kept.slice(1)).toEqual(['the first person’s', [2]]);
  await notes(page).fill('the second person’s'); await qty(page).fill('5'); await page.getByRole('button', { name: 'Add a line' }).click(); const c = line(page, 2).getByRole('combobox', { name: /^Item/ }); await c.fill(B); await page.getByRole('listbox').getByRole('option', { name: B }).first().click(); await qty(page, 2).fill('7');
  await expect(line(page, 2).getByLabel('Rate')).toHaveValue(/^1000/); await line(page, 2).getByLabel('Discount %').fill('1');
  const typed = async () => [await notes(page).inputValue(), await qty(page).inputValue(), await c.inputValue(), await qty(page, 2).inputValue(), await line(page, 2).getByLabel('Rate').inputValue(), await line(page, 2).getByLabel('Discount %').inputValue()], before = await typed(); N('typed', before);
  for (const go of ['first try', 'again']) { await save(page).click(); await refused(page, o); expect(await typed(), go).toEqual(before); expect(await saved(request, o), go).toEqual(kept); }
  // Coming back to the tab re-reads the order: still refused, still kept.
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); }); await page.waitForTimeout(1500); expect(await typed()).toEqual(before); await save(page).click(); await refused(page, o); expect(await saved(request, o)).toEqual(kept);
  N('alert', await page.locator('#main').getByRole('alert').allInnerTexts()); for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `at ${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 800 });
  await page.reload(); await expect(notes(page)).toHaveValue('the first person’s'); await expect(qty(page)).toHaveValue('2'); await notes(page).fill('both'); await qty(page).fill('3'); await save(page).click(); await landed(page, o); expect((await saved(request, o)).slice(1)).toEqual(['both', [3]]);
});
test('a3 someone’s own saves one after another are never refused', async ({ page, request }) => {
  const o = await make(request, false); await open(page, o);
  for (const n of ['2', '3', '4']) { await qty(page).fill(n); await notes(page).fill(`save ${n}`); await save(page).click(); await landed(page, o); expect((await saved(request, o)).slice(1)).toEqual([`save ${n}`, [Number(n)]]); await page.locator('#main').getByRole('link', { name: 'Edit', exact: true }).click(); await expect(page).toHaveURL(/\/edit$/); await expect(notes(page)).toHaveValue(`save ${n}`); }
});
test('a4 both press save together: one wins, the other is told', async ({ page, request }) => {
  const o = await make(request, false); await open(first, o); await open(page, o); await notes(first).fill('one'); await notes(page).fill('two'); await Promise.all([save(first).click(), save(page).click()]);
  const end = async (p: Page) => { await expect.poll(async () => !p.url().endsWith('/edit') || await p.getByText(SAYS).filter({ visible: true }).count() > 0).toBe(true); return p.url().endsWith('/edit') ? 'refused' : 'saved'; }, ends = [await end(first), await end(page)], now = await saved(request, o); N('together', [ends, now]); expect([...ends].sort()).toEqual(['refused', 'saved']); expect(now[1]).toBe(ends[0] === 'saved' ? 'one' : 'two');
});
test('a5 confirmed or cancelled meanwhile: the open form is refused and changes nothing', async ({ page, request }) => {
  const o = await make(request, false); await open(page, o); await post(request, 'post', `/sales/orders/${o}/confirm`, { id: o }); await notes(page).fill('late'); await save(page).click(); await refused(page, o); await expect(notes(page)).toHaveValue('late'); expect(await saved(request, o)).toEqual(['confirmed', 'as made', [1]]);
  await open(page, o); await post(request, 'post', `/sales/orders/${o}/cancel`, { id: o, reason: 'E2E: changed their mind' }); await notes(page).fill('later'); await save(page).click(); await expect(page.locator('#main').getByRole('alert').filter({ hasText: /\S/ }).first()).toBeVisible(); N('cancelled meanwhile says', await page.locator('#main').getByRole('alert').allInnerTexts()); expect(await saved(request, o)).toEqual(['cancelled', 'as made', [1]]);
});
test('a6 Edit pressed on a page that was open before the change never overwrites it unseen', async ({ page, request }) => {
  const o = await make(request, false); await page.goto(`/sales/orders/${o}`); await expect(page.locator('#main')).toContainText('as made'); await open(first, o); await notes(first).fill('newer'); await save(first).click(); await landed(first, o);
  await page.locator('#main').getByRole('link', { name: 'Edit', exact: true }).click(); await expect(page.getByRole('heading', { level: 1, name: 'Edit the order' })).toBeVisible(); await page.waitForTimeout(1500); const showed = await notes(page).inputValue(); await qty(page).fill('9'); await save(page).click();
  await expect.poll(async () => !page.url().endsWith('/edit') || await page.getByText(SAYS).filter({ visible: true }).count() > 0).toBe(true); const now = await saved(request, o); N('opened from an old page', { showed, ended: page.url().endsWith('/edit') ? 'refused' : 'saved', now }); expect(now[1]).toBe('newer');
});
