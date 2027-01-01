// Test round only (#1217): the top bar for every role by width, the phone's filled button, the bell, the price list kept after a failed re-read, and notices on record pages. Made-up data.
import type { Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { as, call, main, seedSales, showTheme, sql } from './o3.ts';
import { stateFor } from './people.ts';
import { bothThemes, faults, rows } from './rows.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [403, 503] });
test.describe.configure({ timeout: 600_000 });
const say = (what: string, v: unknown) => console.log(`O1217 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
// WebKit's own picture-taking adds an inline style the page's rules refuse, which the fixture would count as the page's error.
const shot = async (page: Page, name: string, fullPage = false) => { if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/o1217-${name}-${test.info().project.name}.png`, fullPage }); };
const unread = (page: Page, n: number) => page.route('**/api/me/notifications/unread*', (r) => r.fulfill({ json: { unread: n } }));
let s: Awaited<ReturnType<typeof seedSales>>, po = '';
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(400_000); s = await seedSales(browser, baseURL!); await rows(baseURL!);
  const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    po = (await call<{ id: string }>(c.request, 'post', '/purchasing/orders', { supplierId: s.supplierId, businessDate: indiaDate(new Date()), expectedBy: null, notes: null, lines: [{ itemId: s.itemId, qty: '20', rate: '500' }] })).id;
    say('placing', await call(c.request, 'post', `/purchasing/orders/${po}/place`, { id: po }));
  } finally { await c.close(); }
});
/** The bar as drawn: its height, the menus' rows, words broken over two lines, and blocks on top of each other or off the screen. */
const bar = (page: Page) => page.evaluate(() => {
  const h = document.querySelector<HTMLElement>('.shell-header')!, seen = (e: Element) => e.checkVisibility() && e.getBoundingClientRect().width > 2;
  const menus = [...h.querySelectorAll<HTMLElement>('.shell-app-menus a, .shell-app-menus button')].filter(seen), all = [...h.querySelectorAll<HTMLElement>('a, button, .shell-app, .shell-user-name, .shell-wordmark')].filter(seen);
  const lines = (e: HTMLElement) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].filter((q) => q.width > 1).map((q) => Math.round(q.top / 8))).size; };
  const over: string[] = []; for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) { if (a.contains(b) || b.contains(a)) continue; const p = a.getBoundingClientRect(), q = b.getBoundingClientRect(); if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) over.push(`${a.textContent} x ${b.textContent}`); }
  return { h: Math.round(h.getBoundingClientRect().height), rows: new Set(menus.map((e) => Math.round(e.getBoundingClientRect().top))).size, menu: seen(h.querySelector('.shell-menu-button') ?? h) && h.querySelector('.shell-menu-button') !== null,
    broken: menus.filter((e) => lines(e) > 1).map((e) => e.textContent), last: menus.length > 1 && new Set(menus.map((e) => Math.round(e.getBoundingClientRect().top))).size > 1 ? menus.filter((e) => Math.round(e.getBoundingClientRect().top) === Math.max(...menus.map((m) => Math.round(m.getBoundingClientRect().top)))).map((e) => e.textContent) : [],
    over, off: all.filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.textContent), side: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
const APPS = ['/sales/quotes', '/accounts/journal', '/purchases/orders', '/stock/on-hand', '/workshop/jobs', '/crm/leads', '/hr/employees', '/admin/parties'];
const WIDTHS = [1025, 1100, 1239, 1240, 1241, 1265, 1280, 1366, 1440, 1441];
for (const role of ['admin', 'owner', 'sales', 'counter', 'accounts', 'stores', 'service_head', 'technician']) test(`the top bar for ${role}, 1025 to 1441`, async ({ page, baseURL }) => {
  if (role !== 'admin') await as(page, baseURL!, role);
  for (const path of APPS) {
    await page.setViewportSize({ width: 1366, height: 768 }); await page.goto(path); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
    if (new URL(page.url()).pathname !== path) { say(`${role} ${path} went to`, page.url()); continue; }
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 768 }); await page.waitForTimeout(120); const b = await bar(page); say(`${role} ${path} ${width}`, b);
      expect.soft(b.over, `${role} ${path} ${width} overlaps`).toEqual([]); expect.soft(b.off, `${role} ${path} ${width} off`).toEqual([]); expect.soft(b.broken, `${role} ${path} ${width} broken words`).toEqual([]); expect.soft(b.side, `${role} ${path} ${width} sideways`).toBeLessThanOrEqual(0); expect.soft(b.h, `${role} ${path} ${width} height`).toBeLessThan(110);
      if (width <= 1240) expect.soft(b.h, `${role} ${path} ${width} one row`).toBeLessThan(75);
      if (role === 'admin' && [1025, 1240, 1241, 1366].includes(width) && /quotes|journal/.test(path)) await shot(page, `bar${path.replaceAll('/', '-')}-${width}`);
    }
  }
});
test('the Menu button at 1100 by keyboard: opens, goes somewhere, and gives the focus back', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 768 }); await page.goto('/accounts/journal'); const menu = page.locator('.shell-menu-button').getByRole('button'); await menu.focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('menu')).toBeVisible(); await shot(page, 'menu-open-1100');
  say('items', await page.getByRole('menuitem').allInnerTexts()); await page.keyboard.press('Escape'); await expect(page.getByRole('menu')).toHaveCount(0); await expect(menu).toBeFocused(); await page.keyboard.press('Enter'); await expect(page.getByRole('menuitem').first()).toBeFocused(); await page.keyboard.press('End'); await expect(page.getByRole('menuitem').last()).toBeFocused(); await page.keyboard.press('Enter'); await expect(page).not.toHaveURL(/\/accounts\/journal$/); await bothThemes(page);
});
test('on a phone the filled button fills its row; beside a view switch it keeps its own width', async ({ page }) => {
  for (const [name, path] of [['quotes', '/sales/quotes'], ['customer', `/admin/parties/${s.dealerId}`], ['item', `/admin/items/${s.itemId}`], ['invoice', `/sales/invoices/${s.open.id}`], ['jobs', '/workshop/jobs'], ['parties', '/admin/parties'], ['employees', '/hr/employees']] as const) {
    await page.setViewportSize({ width: 390, height: 800 }); await page.goto(path); await expect(page.locator('.page-head').first()).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(700);
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150);
      const got = await page.evaluate(() => { const head = document.querySelector<HTMLElement>('.page-head')!, acts = head.querySelector<HTMLElement>('.page-head-actions'), main = acts?.querySelector<HTMLElement>(':scope > .kit-button-primary') ?? null; if (acts === null || main === null) return null;
        const w = (e: Element) => Math.round(e.getBoundingClientRect().width), look = () => ({ head: w(head), button: w(main), high: Math.round(head.getBoundingClientRect().height) }), now = look(); acts.style.flexBasis = 'auto'; const before = look(); acts.style.removeProperty('flex-basis'); return { now, before, switch: acts.querySelector('.view-switch') !== null }; });
      const f = await faults(page); say(`head ${name} ${width}`, { ...got, f }); expect.soft(f, `${name} ${width}`).toEqual([]); if (got !== null && !got.switch) expect.soft(got.now.head - got.now.button, `${name} ${width} button short of the edge`).toBeLessThanOrEqual(1); if (width !== 768) await shot(page, `head-${name}-${width}`);
    }
  }
});
test('the bell sits in the middle, with no count, 7 and 99+', async ({ page }) => {
  for (const n of [0, 7, 120]) { await page.unrouteAll(); await unread(page, n); await page.goto('/sales/quotes'); const bell = page.locator('button.bell'); await expect(bell).toBeVisible(); if (n > 0) await expect(bell.locator('.bell-count')).toBeVisible();
    for (const width of [1366, 1100, 768, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150); const m = await bell.evaluate((b) => { const q = b.getBoundingClientRect(), kids = [...b.children].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 2).map((e) => e.getBoundingClientRect()); return { w: Math.round(q.width), h: Math.round(q.height), off: Math.round((Math.min(...kids.map((k) => k.left)) - q.left) - (q.right - Math.max(...kids.map((k) => k.right)))) }; });
      const b = await bar(page); say(`bell ${n} ${width}`, { ...m, bar: b.h, over: b.over }); expect.soft(Math.abs(m.off), `bell ${n} ${width}`).toBeLessThanOrEqual(2); expect.soft(b.over).toEqual([]); expect.soft(b.side).toBeLessThanOrEqual(0); if (width <= 390) await shot(page, `bell-${n}-${width}`); } }
  await showTheme(page, 'dark'); await shot(page, 'bell-120-320-dark'); await bothThemes(page);
});
test('a failed re-read keeps the price list and a typed reason', async ({ page }) => {
  let fail = false, failed = 0; await page.route('**/api/sales/party-price-lists/**', (r) => { if (r.request().method() !== 'GET' || !fail) return r.continue(); failed++; return r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Down', requestId: 'e2e' }) }); });
  await page.goto(`/admin/parties/${s.dealerId}`); await main(page).getByRole('tab', { name: 'Price list', exact: true }).click(); const panel = main(page).getByRole('tabpanel', { name: 'Price list' }), name = panel.getByText(new RegExp(`Odoo list ${s.u}`)); await expect(name).toBeVisible({ timeout: 30_000 }); say('buttons', await panel.getByRole('button').allInnerTexts());
  await panel.getByRole('button', { name: /default/i }).click(); const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')), reason = dialog.getByRole('textbox').first(); await reason.fill('Half typed'); fail = true;
  // Coming back to the tab asks the reads again, as it does for a person.
  await page.evaluate(() => { for (const state of ['hidden', 'visible']) { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }); document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); } });
  await expect.poll(() => failed, { timeout: 30_000 }).toBeGreaterThanOrEqual(3); await page.waitForTimeout(800); say('failed reads', failed); await expect(reason).toHaveValue('Half typed'); page.once('dialog', (d) => void d.accept()); await dialog.getByRole('button', { name: /^(Cancel|Close|Keep)/ }).first().click(); await expect(name).toBeVisible(); await expect(panel.getByRole('alert')).toHaveCount(0);
});
test('notices on a record page stand one gap apart', async ({ page }) => {
  for (const [name, path] of [['purchase order', `/purchases/orders/${po}`], ['supplier', `/admin/parties/${s.supplierId}`], ['customer', `/admin/parties/${s.dealerId}`], ['draft invoice', `/sales/invoices/${s.draft.id}`]] as const) { await page.goto(path); await expect(page.locator('.record-fields')).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(700);
    for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150); const gaps = await page.evaluate(() => { const k = [...document.querySelectorAll('.record-fields > *')].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect()); return k.slice(1).map((q, i) => Math.round(q.top - k[i]!.bottom)); }); const f = await faults(page); say(`gaps ${name} ${width}`, { gaps, f }); expect.soft(gaps.every((g) => g >= 8 && g <= 16), `${name} ${width} ${gaps}`).toBe(true); expect.soft(f).toEqual([]); await shot(page, `gaps-${name.replace(' ', '-')}-${width}`, true); } }
});
test('on a wide screen the head buttons end at the right edge, with or without a sentence', async ({ page }) => {
  const jobs = await sql('select id, status from radcore.jobs order by created_at desc limit 6', []);
  // Its invoice was cancelled, so the posted delivery has its goods to invoice again.
  const dn = String((await sql('select l.delivery_id from radcore.invoice_lines i join radcore.delivery_lines l on l.id = i.delivery_line_id where i.invoice_id = $1 limit 1', [s.cancelled.id]))[0]!['delivery_id']);
  await page.setViewportSize({ width: 1366, height: 800 }); await page.goto(`/sales/deliveries/${dn}`); await expect(page.locator('.page-head-actions > p')).toBeVisible({ timeout: 30_000 }); say('delivery head', await page.locator('.page-head').innerText());
  for (const width of [1366, 1280, 1025, 800, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150); await shot(page, `delivery-${width}`); }
  const all: [string, string][] = [['delivery', `/sales/deliveries/${dn}`], ['quotes', '/sales/quotes'], ['jobs', '/workshop/jobs'], ['customer', `/admin/parties/${s.dealerId}`], ['item', `/admin/items/${s.itemId}`], ['purchase-order', `/purchases/orders/${po}`], ['invoice', `/sales/invoices/${s.open.id}`], ['draft-invoice', `/sales/invoices/${s.draft.id}`], ...jobs.map((j, i): [string, string] => [`job-${i}-${String(j['status'])}`, `/workshop/jobs/${String(j['id'])}`])];
  for (const [name, path] of all) { await page.setViewportSize({ width: 1366, height: 800 }); await page.goto(path); await expect(page.locator('.page-head').first()).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(700);
    for (const width of [1366, 1280, 1025, 800]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150);
      const at = await page.evaluate(() => { const head = document.querySelector('.page-head')!, acts = head.querySelector('.page-head-actions'); if (acts === null) return null; const kids = [...acts.children].filter((e) => e.checkVisibility() && e.tagName !== 'P'), right = Math.max(...kids.map((e) => e.getBoundingClientRect().right)); return { short: Math.round(head.getBoundingClientRect().right - right), wrapped: acts.getBoundingClientRect().top >= head.querySelector('h1')!.getBoundingClientRect().bottom, rows: new Set(kids.map((e) => Math.round(e.getBoundingClientRect().top / 20))).size, sentence: [...acts.querySelectorAll(':scope > p')].map((e) => e.textContent) }; });
      const f = await faults(page); say(`wide ${name} ${width}`, { ...at, f }); expect.soft(f, `${name} ${width}`).toEqual([]); if (at !== null) expect.soft(at.short, `${name} ${width} short of the edge`).toBeLessThanOrEqual(1); if ((at?.sentence.length ?? 0) > 0 || width === 800) await shot(page, `wide-${name}-${width}`); } }
});
test('the Accounts bar keeps to two rows with a long signed-in name', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'owner', 'Kalyanasundaram Venkataraghavan'); await page.goto('/accounts/journal'); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
  for (const width of [...WIDTHS, 1536, 1920]) { await page.setViewportSize({ width, height: 768 }); await page.waitForTimeout(120); const b = await bar(page), name = await page.locator('.shell-user-name').evaluate((e) => Math.round(e.getBoundingClientRect().width)); say(`long name ${width}`, { ...b, name }); expect.soft(b.h, `long name ${width} height`).toBeLessThan(110); expect.soft([...b.over, ...b.off], `long name ${width}`).toEqual([]); if (width === 1366) await shot(page, 'bar-long-name-1366'); }
});
