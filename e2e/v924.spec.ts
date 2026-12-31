// Test round only, never merged (RAD-277, #924): long lists as cards on phones, with rows on every screen. Made-up data.
import { readdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { contractFor, fake, loadContracts } from './fakes924.ts';
import { main, seedSales, sql, theme } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

test.use({ expectedStatuses: [400, 403, 404, 409, 500], actionTimeout: 20_000 });
// WebKit's own screenshots put a stylesheet line in the console: taken out again after each.
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, how: Parameters<Page['screenshot']>[0]) => { const had = said.length; await p.screenshot(how); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
const N = (what: string, v: unknown) => console.log(`V924 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const app = new URL('../apps/web/app/(app)/', import.meta.url), ID = 'e2e0e2e0-0000-4000-8000-000000000924';
const pages = (readdirSync(app, { recursive: true }) as string[]).map((p) => p.replaceAll('\\', '/')).filter((p) => /(^|\/)page\.tsx$/.test(p)).map((p) => `/${p.replace(/\/?page\.tsx$/, '')}`).sort()
  .map((p) => p.replace('[date]', '2026-11-30').replace('[type]', 'invoice').replace('[key]', 'admin').replace(/\[\w+\]/g, ID));
/** Read from the real server: who is signed in, and answers a made-up one can't stand in for. */
const REAL = /^\/(me|admin\/permissions|number-series|settings|notifications.*)$|\/pdf$/;
const contracts = await loadContracts();
type Cookies = Parameters<ReturnType<Page['context']>['addCookies']>[0];
let all: Cookies, sales: Awaited<ReturnType<typeof seedSales>>;
const own = 'abcdefghij'[Number(process.env['TEST_PARALLEL_INDEX'] ?? 0)], ALL = `x_cards_all_${own}`;
const LONG = 'Shree Balaji Electricals and Hardware Trading Company Private Limited';
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  await seedRole(ALL, `E2E ${ALL}`, (await sql('select distinct permission from radcore.role_grants order by 1')).map((r) => String(r['permission'])));
  const a = await apiSignIn(baseURL!, (await seedPerson(ALL)).email); all = (await a.storageState()).cookies as Cookies; await a.dispose();
  sales = await seedSales(browser, baseURL!);
  await sql('update radcore.parties set name = $2 where id = $1', [sales.dealerId, `${LONG} ${sales.u}`], true);
});
test.beforeEach(async ({ page }) => { await page.context().addCookies(all); });
const settled = async (p: Page) => { await expect(main(p)).toBeVisible({ timeout: 20_000 }); await expect(p.locator('.kit-skeleton, .page-state[aria-busy]').filter({ visible: true })).toHaveCount(0, { timeout: 15_000 }).catch(() => undefined); await p.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); };
const faked = (page: Page) => page.route(/\/api\//, async (route) => {
  const url = new URL(route.request().url()), path = url.pathname.replace(/^\/api/, '');
  if (route.request().method() !== 'GET' || REAL.test(path)) return route.fallback();
  const c = contractFor(contracts, path); if (c === undefined) return route.fallback();
  const body = fake(c.output) as Record<string, unknown>; if ('id' in body && path.includes(ID)) body['id'] = ID;
  return route.fulfill({ json: body });
});
type Found = { faults: string[]; swipes: string[]; tables: string[] };
/** Everything a person would see wrong in the tables on screen. */
const measure = (page: Page) => page.evaluate((): Found => {
  const faults: string[] = [], swipes: string[] = [], tables: string[] = [], wide = document.documentElement.clientWidth;
  const cut = (s: string | null) => (s ?? '').trim().replace(/\s+/g, ' ').slice(0, 45);
  const side = document.documentElement.scrollWidth - wide; if (side > 0) faults.push(`page sideways ${side}px`);
  for (const scroll of document.querySelectorAll<HTMLElement>('#main .kit-table-scroll')) {
    if (!scroll.checkVisibility()) continue;
    const box = scroll.closest('.kit-table')!, name = cut(scroll.querySelector('caption')?.textContent ?? scroll.getAttribute('aria-label') ?? '?'), rows = [...scroll.querySelectorAll<HTMLElement>('tbody tr, tfoot tr')].filter((r) => r.checkVisibility() && !r.querySelector('.kit-empty'));
    const first = rows.find((r) => r.matches('[data-row]')) ?? rows[0], kind = first === undefined ? 'empty' : box.matches('.kit-table-cards') && /^(grid|flex)$/.test(getComputedStyle(first).display) ? 'cards' : box.matches('.kit-table-stack') && getComputedStyle(first).display === 'block' ? 'stack' : 'table';
    tables.push(`${name}: ${kind} ${rows.length}`); const over = scroll.scrollWidth - scroll.clientWidth, say = (w: string) => faults.push(`${name}: ${w}`);
    if (kind === 'table' && box.matches('.kit-table-cards') && box.clientWidth <= 768) say(`still a table in ${box.clientWidth}px`); const total = scroll.querySelector<HTMLElement>('tfoot'); if (total !== null && kind !== 'empty') tables.push(`total: ${cut(total.innerText)}`);
    if (over > 1) { if (kind === 'table' || kind === 'empty') swipes.push(`${name} ${over}px (${kind})`); else {
      // What makes it so wide: each cell of the widest row with the least room it can take.
      const least = rows.map((r) => ({ r, cells: [...r.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.checkVisibility()).map((c) => { const old = c.style.cssText; c.style.cssText += ';inline-size:min-content;justify-self:start'; const w = Math.round(c.getBoundingClientRect().width); c.style.cssText = old; return { w, say: `${c.dataset['col'] ?? '-'} ${w}px “${cut(c.textContent)}”` }; }) })).sort((x, y) => Math.max(...y.cells.map((c) => c.w)) - Math.max(...x.cells.map((c) => c.w)))[0]!;
      say(`swipes ${over}px in ${scroll.clientWidth}px: ${least.r.parentElement?.tagName} ${least.cells.map((c) => c.say).join(' | ')}`); } }
    if (kind === 'cards' && scroll.querySelector('tbody [data-row]') !== null) {
      const words = scroll.querySelector<HTMLElement>('.kit-pick-all span'), tick = scroll.querySelector('.kit-pick-all input')?.getBoundingClientRect(), row = scroll.querySelector('tbody .kit-pick input')?.getBoundingClientRect();
      if (words === null || !words.checkVisibility() || words.getBoundingClientRect().width < 20) say('no words “Select all”');
      if (tick !== undefined && row !== undefined && Math.abs(tick.left - row.left) > 2) say(`Select all box ${Math.round(tick.left - row.left)}px off the row boxes`);
    }
    // Off the main list a card has no heading: each value but the first, and each total, names its column.
    if (kind === 'cards' && scroll.closest('.kit-table-cards') !== null && !box.matches('.kit-table-main') && scroll.closest('.kit-table-main') === null) for (const c of scroll.querySelectorAll<HTMLElement>('tbody td, tfoot td')) {
      if (!c.checkVisibility() || cut(c.textContent) === '' || c.matches('.kit-pick, .kit-pick + td, [colspan], [data-label=""]') || (c.closest('tfoot') !== null && (!/\d/.test(c.textContent ?? '') || /^Total/.test((c.textContent ?? '').trim()))) || c.querySelector(':scope > :is(.kit-badge, button, a.kit-button, .kit-actions)') !== null) continue;
      if (/^(none|normal|""|)$/.test(getComputedStyle(c, '::before').content)) say(`no column name: ${cut(c.textContent)}`);
    }
    if (kind === 'table') { const words = scroll.querySelector<HTMLElement>('.kit-pick-all span'); if (words?.checkVisibility()) say('“Select all” words in a plain table'); }
    for (const r of rows) {
      const card = r.getBoundingClientRect(), cells = [...r.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.checkVisibility());
      if (kind !== 'table') for (const el of r.querySelectorAll<HTMLElement>('*')) { const b = el.getBoundingClientRect(); if (el.checkVisibility() && !el.closest('.visually-hidden') && b.width > 1 && (b.right > card.right + 1 || b.left < card.left - 1)) say(`past the card ${Math.round(b.right - card.right)}px: ${el.tagName} ${cut(el.textContent)}`); }
      // Cells of a card never lie on one another.
      if (kind === 'cards') for (const [i, a] of cells.entries()) for (const b of cells.slice(i + 1)) { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) say(`${a.dataset['col'] ?? 'tick'} on ${b.dataset['col'] ?? '?'}`); }
      for (const el of r.querySelectorAll<HTMLElement>('*')) { const s = getComputedStyle(el); if (el.checkVisibility() && !el.closest('.visually-hidden') && !el.matches('input, select, textarea, svg, svg *') && s.overflowX !== 'visible' && s.clipPath === 'none' && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 1) say(`text cut: ${cut(el.textContent)}`); }
      const walk = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
        const parent = node.parentElement; if (parent === null || parent.closest('.visually-hidden, .unit-label, option, script') || !parent.checkVisibility()) continue; const text = node.textContent ?? '';
        const lines = (at: number, long: number) => { const g = document.createRange(); g.setStart(node!, at); g.setEnd(node!, at + long); return new Set([...g.getClientRects()].map((q) => Math.round(q.top))).size; };
        for (const m of text.matchAll(/[^\s/-]+/g)) if (!m[0].includes('@') && m[0].length <= 20 && lines(m.index, m[0].length) > 1) say(`word broken: ${m[0]}`);
        for (const m of text.matchAll(/\d{1,2} [A-Z][a-z]{2,8} \d{4}|₹\s?-?[\d,.]+/g)) if (lines(m.index, m[0].length) > 1) say(`on two lines: ${m[0]}`);
      }
      for (const b of r.querySelectorAll<HTMLElement>('.kit-badge')) if (b.checkVisibility()) { const q = b.getBoundingClientRect(); if (kind !== 'table' && (q.right > wide + 1 || b.scrollWidth > b.clientWidth + 1)) say(`badge cut: ${cut(b.textContent)}`); }
    }
  }
  return { faults: [...new Set(faults)], swipes, tables };
});
const CHUNK = 14;
for (let at = 0; at < pages.length; at += CHUNK) test(`924-1 made-up rows ${at / CHUNK + 1}: ${pages[at]!.replace(ID, 'ID')} on`, async ({ page, pageProblems }) => {
  test.setTimeout(600_000); await faked(page); const found: string[] = [];
  for (const path of pages.slice(at, at + CHUNK)) {
    await page.setViewportSize({ width: 320, height: 740 }); await page.goto(path); await settled(page); const p = path.replace(ID, 'ID');
    for (const width of [320, 390, 760, 800, 1024, 1366]) {
      await page.setViewportSize({ width, height: 740 }); await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); })); const m = await measure(page); if (width === 1366) m.faults = m.faults.filter((f) => !f.startsWith('page sideways'));
      if (m.tables.length > 0 || m.faults.length > 0) N(`${p} ${width}`, m); found.push(...m.faults.filter((x) => !/word broken: (2026|000123)$/.test(x)).map((f) => `${p} ${width}: ${f}`));
    }
    if (pageProblems.length > 0) { N(`${p} said in the console, with made-up values`, [...new Set(pageProblems)].map((x) => x.slice(0, 120)).slice(0, 4)); pageProblems.length = 0; }
    if (found.some((f) => f.startsWith(`${p} 320`))) { await page.setViewportSize({ width: 320, height: 740 }); await main(page).locator('.kit-table').first().scrollIntoViewIfNeeded().catch(() => undefined); await shot(page, { path: test.info().outputPath(`fake${p.replaceAll('/', '_')}.png`) }); }
    if (await main(page).locator('tbody tr').count() === 0) N(`${p} no rows`, (await main(page).innerText()).slice(0, 120));
  }
  expect(found).toEqual([]);
});
test('924-2 real rows: the sales lists, customers and a statement', async ({ page }) => {
  test.setTimeout(400_000); const found: string[] = [];
  for (const path of ['/sales/invoices', '/sales/orders', '/sales/quotes', '/sales/deliveries', '/admin/parties', '/admin/items', '/admin/users', '/approvals', '/accounts/collect', `/accounts/collect/${sales.dealerId}`, '/accounts/journal', '/stock/on-hand']) {
    await page.setViewportSize({ width: 320, height: 740 }); await page.goto(path); await settled(page); const p = path.replace(sales.dealerId, 'DEALER');
    for (const width of [320, 390, 760, 800, 1024]) { await page.setViewportSize({ width, height: 740 }); const m = await measure(page); N(`real ${p} ${width}`, m); found.push(...m.faults.filter((x) => !/word broken: (2026|000123)$/.test(x)).map((f) => `${p} ${width}: ${f}`)); await shot(page, { path: test.info().outputPath(`real${p.replaceAll('/', '_')}-${width}.png`) }); if (width === 320 || width === 800) for (const to of ['dark', 'light'] as const) { await theme(page, to); if (to === 'dark') await shot(page, { path: test.info().outputPath(`real${p.replaceAll('/', '_')}-${width}-dark.png`) }); const axe = (await seriousA11yIssues(page)).map(String); if (axe.length > 0) found.push(`${p} ${width} ${to} axe: ${axe.join(' ')}`); } }
  }
  expect(found).toEqual([]);
});
test('924-3 Select all ticks every row, by touch and by keyboard', async ({ page }) => {
  for (const width of [320, 768, 800]) {
    await page.setViewportSize({ width, height: 740 }); await page.goto('/sales/invoices'); await settled(page); const label = main(page).locator('.kit-pick-all').first(), box = label.getByRole('checkbox'), rows = main(page).locator('tbody [data-row] .kit-pick input');
    await expect(label.getByText('Select all')).toBeVisible(); const count = await rows.count(); expect(count).toBeGreaterThan(1); expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await label.getByText('Select all').click(); await expect(main(page).locator('tbody [data-row] .kit-pick input:checked')).toHaveCount(count); const m = await measure(page); expect(m.faults, `ticked at ${width}`).toEqual([]);
    await box.focus(); await page.keyboard.press('Space'); await expect(main(page).locator('tbody [data-row] .kit-pick input:checked')).toHaveCount(0);
  }
});
test('924-4 a row’s menu opens whole and on top, on the first card and the last', async ({ page, pageProblems }) => {
  test.setTimeout(400_000); await faked(page); const found: string[] = []; let opened = 0;
  for (const path of pages) {
    if (/\/(new|edit)(\/|$)|new-items/.test(path)) continue;
    await page.setViewportSize({ width: 320, height: 740 }); await page.goto(path); await settled(page); const menus = main(page).locator('tbody button[aria-haspopup]:visible'), count = await menus.count(); if (count === 0) continue; const p = path.replace(ID, 'ID');
    for (const width of [320, 768]) for (const i of new Set([0, count - 1])) {
      await page.setViewportSize({ width, height: 740 }); const button = menus.nth(i); if (!await button.isVisible() || await button.isDisabled()) continue;
      await button.scrollIntoViewIfNeeded(); await button.focus(); await page.keyboard.press('Enter'); const items = page.getByRole('menuitem').filter({ visible: true });
      if (!await items.first().waitFor({ timeout: 3_000 }).then(() => true, () => false)) { found.push(`${p} ${width} #${i}: opened no menu`); await page.keyboard.press('Escape'); continue; }
      opened++; await page.waitForTimeout(150);
      found.push(...(await items.evaluateAll((all) => all.flatMap((e) => { const r = e.getBoundingClientRect(), wide = document.documentElement.clientWidth, out: string[] = []; if (r.left < -1 || r.right > wide + 1) out.push(`${e.textContent} off the screen`); if (r.bottom <= innerHeight && r.top >= 0) { const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (top === null || !e.contains(top)) out.push(`${e.textContent} under ${top?.tagName} ${top?.textContent?.slice(0, 30)}`); } else out.push(`${e.textContent} below the fold`); return out; }))).map((f) => `${p} ${width} #${i}: ${f}`));
      await page.keyboard.press('Escape'); if (await items.count() > 0) found.push(`${p} ${width} #${i}: Escape left it open`); else if (!await expect(button).toBeFocused({ timeout: 1000 }).then(() => true, () => false)) found.push(`${p} ${width} #${i}: focus lost after Escape`);
    }
  }
  N('menus opened', opened); pageProblems.length = 0; expect(opened).toBeGreaterThan(5); expect(found).toEqual([]);
});
test('924-5 To pay says overdue, due this week and oldest due at every width', async ({ page }) => {
  const f = { outstanding: '1234567.89', overdue: '7654321.09', dueThisWeek: '2345678.12', oldestDue: '2026-03-17', notOnABill: '3456789.45' }, found: string[] = [];
  await page.route(/\/api\/to-pay(\?|$)/, (r) => r.fulfill({ json: { items: [{ partyId: ID, name: LONG, ...f }, { partyId: ID.replace(/.$/, '5'), name: 'Bolt', ...f, notOnABill: '0.00', oldestDue: null }], next: null, totals: f } }));
  await page.goto('/accounts/to-pay'); await settled(page); const row = page.locator('.to-pay tbody tr').first(); await expect(row).toBeVisible();
  for (const width of [320, 390, 760, 768, 769, 780, 800, 816, 817, 850, 900, 1024, 1366]) for (const to of ['light', 'dark'] as const) { await page.setViewportSize({ width, height: 740 }); await theme(page, to);
    for (const [what, text] of [['owed', '12,34,567.89'], ['overdue', '76,54,321.09'], ['this week', '23,45,678.12'], ['oldest due', '17-03-2026|17 Mar 2026'], ['not on a bill', '34,56,789.45']] as const) { const seen = await row.evaluate((r, t) => { let n = 0; const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT); for (let x = w.nextNode(); x !== null; x = w.nextNode()) if (new RegExp(t).test(x.textContent ?? '') && x.parentElement!.checkVisibility() && x.parentElement!.closest('.visually-hidden') === null) { const g = document.createRange(); g.selectNode(x); const b = g.getBoundingClientRect(); if (b.width > 1 && b.left >= 0 && b.right <= document.documentElement.clientWidth) n++; } return n; }, text); if (seen !== 1) found.push(`${width}: ${what} seen ${seen} times`); }
    const m = await measure(page); found.push(...m.faults.filter((x) => !/word broken: (2026|000123)$/.test(x)).map((x) => `${width}: ${x}`)); if (to === 'light') N(`to pay ${width}`, m); if ([320, 800].includes(width)) { await shot(page, { path: test.info().outputPath(`to-pay-${width}-${to}.png`) }); found.push(...(await seriousA11yIssues(page)).map((x) => `${width} ${to}: ${String(x)}`)); } }
  expect([...new Set(found)]).toEqual([]);
});
test('924-8 by keyboard: sort the job register as cards', async ({ page }) => {
  await faked(page); let sorted = 0;
  for (const width of [320, 800]) {
    await page.setViewportSize({ width, height: 740 }); await page.goto('/workshop/register'); await settled(page); const buttons = main(page).locator('.kit-sort').filter({ visible: true }), count = await buttons.count(); N(`sort buttons /workshop/register ${width}`, await buttons.allInnerTexts());
    for (let i = 0; i < count; i++) { const b = buttons.nth(i), box = (await b.boundingBox())!; expect(box.x >= 0 && box.x + box.width <= width && box.height >= 24, `sort ${i}`).toBe(true); const th = b.locator('xpath=ancestor::th[1]'), before = await th.getAttribute('aria-sort'); await b.focus(); await page.keyboard.press('Enter'); await expect.poll(() => th.getAttribute('aria-sort')).not.toBe(before); await settled(page); await expect(b).toBeFocused(); sorted++; }
  }
  expect(sorted).toBeGreaterThan(0);
});
test('924-6 by keyboard: sort a list of cards, then open a row', async ({ page }) => {
  let sorted = 0; for (const width of [320, 800]) for (const [path, open] of [['/sales/invoices', /\/sales\/invoices\/[0-9a-f-]{36}/], ['/admin/parties', /\/admin\/parties\/[0-9a-f-]{36}/], ['/sales/orders', /\/sales\/orders\/[0-9a-f-]{36}/]] as const) {
    await page.setViewportSize({ width, height: 740 }); await page.goto(path); await settled(page); const buttons = main(page).locator('.kit-sort').filter({ visible: true }), count = await buttons.count(); N(`sort buttons ${path} ${width}`, await buttons.allInnerTexts());
    for (let i = 0; i < count; i++) { const b = buttons.nth(i), box = (await b.boundingBox())!; expect(box.x >= 0 && box.x + box.width <= width && box.height >= 24, `${path} sort ${i}`).toBe(true); const th = b.locator('xpath=ancestor::th[1]'), before = await th.getAttribute('aria-sort'); await b.focus(); await page.keyboard.press('Enter'); await expect.poll(() => th.getAttribute('aria-sort')).not.toBe(before); await settled(page); await expect(b).toBeFocused(); sorted++; }
    const link = main(page).locator('tbody tr[data-row] a, tbody tr a').filter({ visible: true }).first(); await link.focus(); await expect(link).toBeFocused(); const alt = test.info().project.name === 'webkit' ? 'Alt+' : ''; await page.keyboard.press(`${alt}Shift+Tab`); await page.keyboard.press(`${alt}Tab`); await expect(link).toBeFocused(); if (width === 320) await shot(page, { path: test.info().outputPath(`focus${path.replaceAll('/', '_')}.png`) }); await page.keyboard.press('Enter'); await expect(page).toHaveURL(open); }
});
test('924-7 made-up rows really dark, with approvals, a statement, a Vyapar document and Security events', async ({ page, pageProblems }) => {
  test.setTimeout(600_000); await faked(page); const found: string[] = [];
  for (const path of [...pages.filter((p) => p.includes('approvals')), '/accounts/to-pay', '/accounts/journal', '/accounts/collect', `/accounts/collect/${ID}`, `/accounts/vyapar/documents/invoice/${ID}`, '/admin/users', '/admin/audit', 'security']) {
    await page.setViewportSize({ width: 320, height: 740 }); await page.goto(path === 'security' ? '/admin/audit' : path); await settled(page); if (path === 'security') { await main(page).getByRole('tab', { name: 'Security events' }).or(main(page).getByRole('link', { name: 'Security events' })).or(main(page).getByRole('button', { name: 'Security events' })).first().click(); await settled(page); }
    const p = path.replace(ID, 'ID'); for (const width of [320, 390, 800]) for (const to of ['dark', 'light'] as const) { await page.setViewportSize({ width, height: 740 }); await theme(page, to); if (width !== 390) await shot(page, { path: test.info().outputPath(`madeup${p.replaceAll('/', '_')}-${width}-${to}.png`) }); const m = await measure(page); found.push(...m.faults.filter((x) => !/word broken: (2026|000123)$/.test(x)).map((x) => `${p} ${width}: ${x}`)); if (to === 'dark') N(`dark ${p} ${width}`, m.tables); if (width === 320) found.push(...(await seriousA11yIssues(page)).map((x) => `${p} ${width} ${to}: ${String(x)}`)); } }
  pageProblems.length = 0; expect([...new Set(found)]).toEqual([]);
});
