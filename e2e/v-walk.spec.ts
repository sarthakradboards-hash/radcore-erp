// Test round only, never merged (RAD-277, #979): the top bar's rows, one title size, a filter's button and the month hint. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { NAV } from '../apps/web/components/shell/nav.ts';
import { apiSession, changePerson, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.describe.configure({ timeout: 600_000 });
test.use({ storageState: stateFor('admin'), viewport: { width: 1366, height: 768 }, actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`VW ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Dark as a person chooses it: kept in the browser, read before the first paint. */
const dark = (p: Page) => p.addInitScript(() => localStorage.setItem('radcore-theme', 'dark'));
const open = async (page: Page, path: string) => { await page.goto(path); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible(); };

for (const app of NAV.filter((a) => a.pages.length > 1)) test(`w1 ${app.label}: the top bar keeps its height on every page of the app, and titles are one size`, async ({ page }) => {
  const wrong: string[] = [], heights: Record<number, Record<number, string[]>> = {}, sizes: Record<number, Record<string, string[]>> = {};
  for (const path of new Set(app.pages.map((p) => p.href))) {
    await page.setViewportSize({ width: 1366, height: 768 }); await open(page, path);
    for (const width of [1366, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      const m = await page.evaluate(() => {
        const bar = document.querySelector('.shell-header')!, items = [...document.querySelectorAll('.shell-app-menus > li')].filter((e) => e.getClientRects().length > 0);
        return { h: Math.round(bar.getBoundingClientRect().height), rows: new Set(items.map((e) => Math.round(e.getBoundingClientRect().top))).size, current: document.querySelectorAll('.shell-app-menus [aria-current]').length,
          titles: [...document.querySelectorAll('#main h1')].map((e) => getComputedStyle(e).fontSize), side: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      ((heights[width] ??= {})[m.h] ??= []).push(path); for (const s of m.titles) ((sizes[width] ??= {})[s] ??= []).push(path);
      if (m.side > 0) wrong.push(`${path} at ${width}: ${m.side} px sideways`);
      if (width === 1366 && m.titles.length !== 1) wrong.push(`${path}: ${m.titles.length} titles`);
      if (width === 1366 && path === app.pages[0]!.href) N(`${app.label} rows at 1366`, { height: m.h, rows: m.rows });
    }
  }
  for (const [what, all] of [['bar height', heights], ['title size', sizes]] as const) for (const [width, seen] of Object.entries(all)) if (Object.keys(seen).length > 1) wrong.push(`${what} at ${width}: ${JSON.stringify(seen)}`);
  N(`${app.label} title sizes`, Object.fromEntries(Object.entries(sizes).map(([w, s]) => [w, Object.keys(s)]))); expect(wrong).toEqual([]);
});
for (const [name, path, hint] of [['GSTR-1', '/accounts/gst/gstr1', 'YYYY-MM, for example 2026-10'], ['GSTR-3B', '/accounts/gst/gstr3b', 'YYYY-MM, for example 2026-10'], ['filings', '/accounts/gst/filings', 'YYYY-MM, for example 2026-10'], ['payroll', '/hr/payroll', 'YYYY-MM'], ['attendance', '/hr/attendance', 'YYYY-MM']] as const)
  test(`w2 ${name}: the month box says its format only where the browser has no month box, light and dark`, async ({ page, browserName }) => {
    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') await dark(page); await open(page, path); await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const box = page.locator('#main').getByLabel('Month', { exact: true }); await expect(box).toBeVisible(); const plain = await box.evaluate((e: HTMLInputElement) => e.type === 'text'); expect(plain).toBe(browserName !== 'chromium');
      await expect(page.locator('#main').getByText(hint, { exact: true })).toHaveCount(plain ? 1 : 0);
      const ids = await box.evaluate((e) => (e.getAttribute('aria-describedby') ?? '').split(' ').filter((i) => i !== '').map((i) => document.getElementById(i)?.textContent ?? `missing ${i}`)); expect(ids).toEqual(plain ? [hint] : []);
      for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 768 }); expect(await sideways(page), `${width}`).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); }
      await page.setViewportSize({ width: 1366, height: 768 });
    }
  });
for (const path of ['/accounts/gst/gstr1', '/accounts/gst/gstr3b']) test(`w3 ${path}: Show sits beside the month, at its own width, and still works`, async ({ page }) => {
  await open(page, path); const box = page.locator('#main').getByLabel('Month', { exact: true }), show = page.getByRole('button', { name: 'Show', exact: true });
  for (const width of [1366, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 768 }); const b = (await box.boundingBox())!, s = (await show.boundingBox())!; N(`${path} at ${width}`, { box: b, show: s });
    if (width > 768) expect(s.width, `${width}`).toBeLessThan(160); expect(s.height).toBeGreaterThanOrEqual(24); expect(s.x + s.width).toBeLessThanOrEqual(width);
    // Beside it, or under it where there is no room: never over it.
    expect(s.x >= b.x + b.width - 0.5 || s.y >= b.y + b.height - 0.5, `${width}: over the box`).toBe(true); if (width === 1366) { expect(s.x).toBeGreaterThan(b.x + b.width - 0.5); expect(Math.abs(s.y + s.height - b.y - b.height), 'level with its box').toBeLessThanOrEqual(2); }
  }
  // Refused, the words under the box must not move the button off its line.
  await page.setViewportSize({ width: 1366, height: 768 }); await box.fill(''); await show.click(); await expect(box).toHaveAttribute('aria-invalid', 'true');
  const b = (await box.boundingBox())!, s = (await show.boundingBox())!; expect(Math.abs(s.y + s.height - b.y - b.height), 'level while refused').toBeLessThanOrEqual(2);
  await box.fill('2026-08'); await show.click(); await expect(page).toHaveURL(/month=2026-08/);
});
test('w4 dashboards: a legend’s dot is on its name’s line, long place names too', async ({ page, browser, baseURL }) => {
  const u = randomUUID().slice(0, 5).toUpperCase(), today = indiaDate(new Date()); await openYearFor(today);
  const c = await browser.newContext({ baseURL: baseURL!, storageState: stateFor('admin') });
  const post = async (path: string, data: unknown) => { const r = await c.request.post(`/api${path}`, { data, headers: { origin: new URL(baseURL!).origin, 'idempotency-key': randomUUID() } }); expect(r.status(), `${path}: ${await r.text()}`).toBe(200); return (await r.json()) as { id: string }; };
  const { id: categoryId } = await post('/item-categories', { name: `Dot goods ${u}` });
  const { id: itemId } = await post('/items', { sku: `DOT-${u}`, name: `Dot part ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' });
  for (const [i, name] of [`Main store ${u}`, `Workshop shelf behind the long counter on the first floor ${u}`, `Van ${u}`].entries()) { const { id } = await post('/stock/locations', { code: `D${i}-${u}`, name, kind: 'store' }); await receiveStock([{ itemId, qty: String(3 + i), rate: '500' }], id, today); }
  await c.close();
  for (const path of ['/dashboard', '/dashboard/accounts', '/dashboard/sales', '/dashboard/stores', '/dashboard/hr']) for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 768 }); await open(page, path); await page.waitForLoadState('networkidle');
    const off = await page.evaluate(() => { const all = [...document.querySelectorAll('.dash-legend-list li')]; return { n: all.length, off: all.filter((li) => { const d = li.querySelector('.dash-swatch')!.getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(li.querySelector('.dash-name') ?? li); const t = r.getBoundingClientRect(); return d.width < 11 || d.bottom < t.top || d.top > t.bottom; }).length }; });
    N(`${path} at ${width} legends`, off); expect(off.off, path).toBe(0); if (path === '/dashboard/stores') expect(off.n, 'a legend to look at').toBeGreaterThan(1); expect(await sideways(page)).toBeLessThanOrEqual(0);
  }
});

const FORMS = ['/sales/quotes/new', '/sales/orders/new', '/sales/invoices/new', '/sales/deliveries/new', '/sales/delivery-returns/new', '/sales/credit-notes/new', '/sales/test-rides/new', '/sales/bookings/new', '/purchases/orders/new', '/purchases/receipts/new', '/purchases/bills/new',
  '/purchases/returns/new', '/stock/adjustments/new', '/stock/counts/new', '/stock/transfers/new', '/stock/job-work/new', '/stock/job-work/receipts/new', '/accounts/journal/new', '/accounts/expenses/new', '/accounts/payments/new', '/accounts/transfers/new', '/crm/leads/new', '/workshop/jobs/new', '/workshop/intake'];
const EDITS = ['/accounts/expenses', '/purchases/receipts', '/sales/deliveries', '/sales/delivery-returns'].map((p) => `${p}/${randomUUID()}/edit`).concat(`/crm/leads/${randomUUID()}/quote`);
test.describe('w5', () => {
  test.use({ expectedStatuses: [403, 404] });
  test('w5 someone who may not save gets the one card on every form, with a way out; dark and phone too', async ({ page, baseURL }) => {
    await seedRole('walk_none', 'Walk may save nothing', ['session:read']); const a = await apiSession(baseURL!, (await seedPerson('walk_none')).email); await changePerson(page, (await a.storageState()).cookies); await a.dispose();
    const wrong: string[] = [];
    for (const path of [...FORMS, ...EDITS]) {
      await page.setViewportSize({ width: 1366, height: 768 }); await open(page, path); const m = page.locator('#main');
      const seen = { title: await m.getByRole('heading', { level: 1 }).allInnerTexts(), says: await m.getByText('Your role can’t save this, so the form isn’t shown.').count(), forms: await m.locator('form').count(), out: await m.locator('a').allInnerTexts(), says2: await m.getByRole('alert').allInnerTexts() };
      if (seen.title.join() !== 'You can’t open this' || seen.says !== 1 || seen.forms !== 0 || seen.out.length === 0) wrong.push(`${path}: ${JSON.stringify(seen)}`); else N(`${path} way out`, seen.out);
      await page.setViewportSize({ width: 320, height: 640 }); if (await sideways(page) > 0) wrong.push(`${path}: sideways at 320`);
    }
    expect(wrong).toEqual([]); await expectAccessible(page); await dark(page); await open(page, FORMS[0]!); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark'); await expectAccessible(page);
  });
});
test('w5 someone who may save still gets every form', async ({ page }) => {
  const wrong: string[] = []; for (const path of FORMS) { await open(page, path); if (await page.locator('#main').getByText(/You can’t open this|Your role can’t save this/).count() > 0) wrong.push(path); } expect(wrong).toEqual([]);
});
test('w6 Approvals is named in the top bar once, at every width, and no other page borrows its name', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) { if (theme === 'dark') await dark(page); await open(page, '/approvals'); await expect(page.locator('html')).toHaveAttribute('data-theme', theme); await expect(page.locator('.shell-app')).toHaveText(['Approvals']);
    for (const width of [1366, 768, 390, 320]) { await page.setViewportSize({ width, height: 768 }); N(`approvals ${theme} ${width}`, { shown: await page.locator('.shell-app').isVisible(), bar: (await page.locator('.shell-header').boundingBox())!.height }); expect(await sideways(page)).toBeLessThanOrEqual(0); if (width === 1366 || width === 320) await expectAccessible(page); } await page.setViewportSize({ width: 1366, height: 768 }); }
  for (const [path, app] of [['/sales/approvals', 'Sales'], ['/hr/pay-approvals', null], ['/accounts/gst/filings/approvals', 'Accounts']] as const) { await open(page, path); const names = await page.locator('.shell-app').allInnerTexts(); N(`${path} app`, names); expect(names).toHaveLength(1); expect(names).not.toContain('Approvals'); if (app !== null) expect(names).toEqual([app]); }
  await open(page, '/'); await expect(page.locator('.shell-app')).toHaveCount(0);
});
test('w7 every filter’s button: level with a box on its line, never over one, on the screen', async ({ page }) => {
  test.setTimeout(600_000);
  const wrong: string[] = []; let seen = 0;
  for (const path of new Set(NAV.flatMap((a) => a.pages.map((p) => p.href)))) {
    // Unhurried: too many pages at once and the API's own limit answers 429.
    await page.waitForTimeout(1_000); await page.setViewportSize({ width: 1366, height: 768 }); await open(page, path); await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); if (await page.locator('#main .kit-filter .kit-form-foot > .kit-button').count() === 0) continue;
    for (const width of [1366, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      const got = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#main .kit-filter .kit-form-foot > .kit-button')].filter((b) => b.checkVisibility()).map((b) => {
        const q = b.getBoundingClientRect(), boxes = [...b.closest('.kit-filter')!.querySelectorAll<HTMLElement>('input, select')].filter((x) => x.checkVisibility()).map((x) => x.getBoundingClientRect()).filter((x) => x.width > 30), line = boxes.filter((x) => x.top < q.bottom && x.bottom > q.top);
        return { say: b.innerText, w: Math.round(q.width), off: line.length === 0 ? null : Math.round(Math.max(...line.map((x) => Math.abs(x.bottom - q.bottom)))), over: boxes.some((x) => Math.min(q.right, x.right) - Math.max(q.left, x.left) > 1 && Math.min(q.bottom, x.bottom) - Math.max(q.top, x.top) > 1), out: q.right > document.documentElement.clientWidth }; }));
      for (const b of got) { seen++; N(`${path} ${width}`, b); if (b.over || b.out || (b.off ?? 0) > 2 || (width > 768 && b.w > 200)) wrong.push(`${path} ${width}: ${JSON.stringify(b)}`); }
    }
  }
  expect(seen).toBeGreaterThan(3); expect(wrong).toEqual([]);
});
test.describe('w8', () => {
  test.use({ storageState: { cookies: [], origins: [] }, expectedStatuses: [401] });
  test('w8 the sign-in and reset titles are the size of every other page’s', async ({ page }) => {
    for (const path of ['/sign-in', '/password-reset']) { await open(page, path); const at: Record<number, string> = {}; for (const width of [1366, 390, 320]) { await page.setViewportSize({ width, height: 768 }); at[width] = await page.getByRole('heading', { level: 1 }).first().evaluate((e) => getComputedStyle(e).fontSize); expect(await sideways(page)).toBeLessThanOrEqual(0); } N(path, at); expect(at[1366]).toBe('24px'); expect(parseFloat(at[390]!)).toBeLessThan(24); expect(at[320]).toBe(at[390]); await expectAccessible(page); await page.setViewportSize({ width: 1366, height: 768 }); }
  });
});
