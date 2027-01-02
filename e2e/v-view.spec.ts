// Test round only, never merged (RAD-277, #1132): on a long form the box with the cursor, and a picker's list, stay between the head and the bar at the foot. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [422] });
test.describe.configure({ timeout: 300_000 });
const u = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date()), PARTY = `View party ${u}`, SHOP = `View shop ${u}`, PART = `View part ${u}`, MANY = 14;
const N = (what: string, v: unknown) => console.log(`VV ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
async function post<T = { id: string }>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> { const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000); await openYearFor(today); const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), r = c.request;
  try {
    await post(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }); const { id: categoryId } = await post(r, 'post', '/item-categories', { name: `View goods ${u}` }), ids: string[] = [];
    for (let n = 1; n <= MANY; n++) ids.push((await post(r, 'post', '/items', { sku: `VV${n}-${u}`, name: `${PART} ${String(n).padStart(2, '0')}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' })).id);
    const { id: shop } = await post(r, 'post', '/stock/locations', { code: `VV-${u}`, name: SHOP, kind: 'store' }); await receiveStock(ids.map((itemId) => ({ itemId, qty: '20', rate: '100' })), shop, today);
    await post(r, 'post', '/parties', { name: PARTY, kinds: ['customer', 'supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' });
  } finally { await c.close(); }
});
const line = (page: Page, n: number) => page.getByRole('group', { name: new RegExp(`^Line ${n}\\b`) }), list = (page: Page) => page.getByRole('listbox', { name: 'Suggestions' });
const choose = async (page: Page, label: string) => { await page.getByRole('combobox', { name: label, exact: true }).fill(PARTY); await page.getByRole('option', { name: PARTY }).first().click(); };
type Form = { name: string; item: boolean; open: (page: Page) => Promise<void> };
const lines = (path: string, who: string) => async (page: Page) => { await page.goto(path); await choose(page, who); for (let n = 2; n <= 12; n++) await page.getByRole('button', { name: 'Add a line', exact: true }).click(); await expect(line(page, 12)).toBeVisible(); };
const tiles = (path: string, customer: boolean) => async (page: Page) => {
  await page.goto(path); if (customer) await choose(page, 'Customer'); await page.getByLabel('Goods leave from').selectOption({ label: SHOP }); await page.getByRole('searchbox', { name: 'Search or scan' }).fill(PART);
  for (let n = 1; n <= 12; n++) { const name = `${PART} ${String(n).padStart(2, '0')}`; await page.locator('.quick-tile').filter({ hasText: name }).click(); await expect(page.getByRole('group', { name })).toBeVisible(); await page.getByRole('group', { name }).getByLabel(/^Rate/).first().fill('100'); }
};
const FORMS: Form[] = [
  { name: 'quote', item: true, open: lines('/sales/quotes/new', 'Customer') }, { name: 'purchase order', item: true, open: lines('/purchases/orders/new', 'Supplier') },
  { name: 'supplier bill', item: false, open: async (page) => { await page.goto('/purchases/bills/new'); await choose(page, 'Supplier'); for (let n = 1; n <= 12; n++) await page.getByRole('button', { name: 'Add a charge', exact: true }).click(); } },
  { name: 'new invoice', item: false, open: tiles('/sales/invoices/new-items', true) }, { name: 'quick bill', item: false, open: tiles('/sales/quick-bill', false) },
];
/** The part of the screen a person sees, and where the focused thing lies in it. */
const look = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null, main = document.querySelector('#main'), BARS = '.kit-save-bar, .kit-form-foot'; if (el === null || main === null) return { in: false, bar: false, what: 'nothing', under: 0, over: 0 };
  const r = el.getBoundingClientRect(), head = Math.max(0, document.querySelector('.shell-header')?.getBoundingClientRect().bottom ?? 0); let floor = window.innerHeight;
  for (const b of document.querySelectorAll(BARS)) { const s = b.getBoundingClientRect(); if (s.height > 0 && ['fixed', 'sticky'].includes(getComputedStyle(b).position) && s.left < r.right && s.right > r.left && s.top < floor) floor = s.top; }
  const label = el.getAttribute('aria-label') ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? '';
  return { in: main.contains(el) && el !== main, bar: el.closest(BARS) !== null, what: `${el.tagName.toLowerCase()} ${label.trim().slice(0, 40)}`, under: r.height > floor - head ? 0 : Math.round(head - r.top), over: r.height > floor - head ? 0 : Math.round(r.bottom - floor) };
});
const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))); }));
async function walk(page: Page, key: 'Tab' | 'Shift+Tab') {
  const bad: unknown[] = []; let steps = 0;
  for (; steps < 260; steps++) {
    await page.keyboard.press(key); await settle(page); let at = await look(page);
    if (at.in && !at.bar && (at.under > 1 || at.over > 1)) { await page.waitForTimeout(400); at = await look(page); if (at.under > 1 || at.over > 1) bad.push([steps, at.what, at.under, at.over]); }
    if (key === 'Tab' ? at.bar || (!at.in && steps > 3) : !at.in) break;
  }
  return { steps, bad };
}
const listAt = (page: Page) => list(page).evaluate((el) => {
  const pop = el.closest('.kit-picker-pop')!.getBoundingClientRect(), box = el.closest('.kit-picker')!.querySelector('input')!.getBoundingClientRect(), on = el.querySelector('[data-selected="true"]')?.getBoundingClientRect(), head = Math.max(0, document.querySelector('.shell-header')?.getBoundingClientRect().bottom ?? 0); let floor = window.innerHeight;
  for (const b of document.querySelectorAll('.kit-save-bar, .kit-form-foot')) { const s = b.getBoundingClientRect(); if (s.height > 0 && ['fixed', 'sticky'].includes(getComputedStyle(b).position) && s.left < pop.right && s.right > pop.left && s.top < floor) floor = s.top; }
  return { top: Math.round(pop.top - head), foot: Math.round(floor - pop.bottom), left: Math.round(pop.left), right: Math.round(document.documentElement.clientWidth - pop.right), tall: Math.round(pop.height), picked: on === undefined ? null : Math.round(Math.min(on.top - pop.top, pop.bottom - on.bottom)), overBox: Math.round(Math.min(pop.bottom, box.bottom) - Math.max(pop.top, box.top)) };
});
const clear = async (page: Page, what: string) => { await settle(page); await page.waitForTimeout(250); const a = await listAt(page); N(what, a); expect.soft(a.top, `${what}: under the head`).toBeGreaterThanOrEqual(-1); expect.soft(a.foot, `${what}: over the bar`).toBeGreaterThanOrEqual(-1); expect.soft(a.left, what).toBeGreaterThanOrEqual(0); expect.soft(a.right, what).toBeGreaterThanOrEqual(0); expect.soft(a.picked ?? -99, `${what}: the marked choice shows`).toBeGreaterThanOrEqual(-1); expect.soft(a.overBox, `${what}: the box itself stays readable`).toBeLessThanOrEqual(1); };

for (const f of FORMS) for (const [width, height] of [[320, 640], [390, 800], [1366, 768]] as const) test(`${f.name} at ${width}: by keyboard alone the cursor is never behind a bar`, async ({ page }) => {
  await page.setViewportSize({ width, height }); await f.open(page); await page.waitForTimeout(800);
  await page.evaluate(() => { scrollTo(0, 0); const m = document.querySelector<HTMLElement>('#main')!; m.tabIndex = -1; m.focus({ preventScroll: true }); });
  const down = await walk(page, 'Tab'), up = await walk(page, 'Shift+Tab'); N(`${f.name} ${width} walk`, { down: [down.steps, down.bad.length, down.bad.slice(0, 8)], up: [up.steps, up.bad.length, up.bad.slice(0, 8)] });
  expect.soft(down.steps, 'the whole form was walked').toBeGreaterThan(24); expect.soft(down.bad, 'down').toEqual([]); expect.soft(up.bad, 'up').toEqual([]);
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'no sideways scroll').toBeLessThanOrEqual(0);
});
for (const f of FORMS.filter((x) => x.item)) for (const [width, height] of [[320, 640], [390, 800], [1366, 768]] as const) test(`${f.name} at ${width}: an item's list stays on screen and clear of the bar`, async ({ page }) => {
  await page.setViewportSize({ width, height }); await f.open(page);
  for (const n of [1, 6, 12]) {
    const box = line(page, n).getByRole('combobox', { name: /^Item/ }); await box.focus(); await page.keyboard.type(PART); await expect(list(page).getByRole('option', { name: PART })).toHaveCount(MANY); await clear(page, `${f.name} ${width} line ${n}`);
    for (let k = 1; k < MANY; k++) await page.keyboard.press('ArrowDown'); await clear(page, `${f.name} ${width} line ${n}, last choice`);
    if (n === 12 && width < 768) { await page.setViewportSize({ width, height: 420 }); await clear(page, `${f.name} ${width} line ${n}, a phone's keyboard up`); await page.setViewportSize({ width, height }); }
    await page.keyboard.press('Enter'); await expect(list(page)).toHaveCount(0); await expect(box).toHaveValue(new RegExp(PART)); const at = await look(page); expect.soft([at.under > 1, at.over > 1], `after choosing in line ${n}`).toEqual([false, false]);
  }
});
test('new invoice at 390: figures that arrive don’t pull back someone who scrolled away, and do keep a box in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 }); await FORMS[3]!.open(page); await page.waitForTimeout(1000); const first = page.getByRole('group', { name: `${PART} 06` }).getByLabel(/^Rate/).first();
  let gate = Promise.resolve(), open = () => {}; await page.route(/\/api\/sales\/quick-bills\/preview/, async (route) => { await gate; await route.continue(); }); const hold = () => { gate = new Promise<void>((d) => { open = d; }); };
  const still = async () => { let y = -1; await expect.poll(async () => { const was = y; y = await page.evaluate(() => scrollY); return y === was; }, { intervals: [500], timeout: 15_000 }).toBe(true); return y; };
  hold(); await first.fill('120'); await page.waitForTimeout(1000); open(); await page.waitForTimeout(1500); const kept = await look(page); N('after the figures', kept); expect([kept.under > 1, kept.over > 1]).toEqual([false, false]);
  hold(); const tall = () => page.evaluate(() => document.documentElement.scrollHeight); const asked = page.waitForRequest(/quick-bills\/preview/); await first.fill('130'); await asked; await page.mouse.move(190, 300); for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 500); const y = await still(), h = await tall(); await expect(first).not.toBeInViewport(); open(); await page.waitForTimeout(2000); const then = await still(); N('scrolled away, then the figures came', [y, then, h, await tall()]); expect(Math.abs(then - y)).toBeLessThanOrEqual(2); await expect(first).not.toBeInViewport();
});
