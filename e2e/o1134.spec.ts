// Test round only (#1134: D-022, the top bar on a tablet). Made-up data.
import type { Page } from '@playwright/test';
import './audit-probe.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, focused, showTheme } from './o3.ts';
import { builtInRoles, stateFor } from './people.ts';
test.use({ actionTimeout: 15_000 });
test.describe.configure({ timeout: 420_000 });
const say = (what: string, v: unknown) => console.log(`O1134 ${what} => ${JSON.stringify(v)}`);
const WIDTHS = [320, 480, 481, 600, 700, 768, 820, 900, 1000, 1024, 1025, 1100, 1280];
/** Two figures on the bell, its widest usual state: only the count's answer is made up. */
const unread = (page: Page, n: number) => page.route(/\/api\/me\/notifications\/unread/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ unread: n }) }));
/** What is drawn in the bar: its height, each control's box, how many rows they make, overlaps, anything off the screen. */
const bar = (page: Page) => page.evaluate(() => {
  const head = document.querySelector('.shell-header')!, box = head.getBoundingClientRect();
  const seen = [...head.querySelectorAll<HTMLElement>('a, button, .shell-app, .shell-user-name')].filter((e) => e.checkVisibility()).map((e) => ({ name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30), cls: e.className, r: e.getBoundingClientRect() })).filter((e) => e.r.width > 1);
  const faults: string[] = [];
  seen.forEach((a, i) => { if (a.r.left < -0.5 || a.r.right > document.documentElement.clientWidth + 0.5) faults.push(`off the screen: ${a.name}`); if (a.r.bottom > box.bottom + 0.5) faults.push(`below the bar: ${a.name}`);
    for (const b of seen.slice(i + 1)) if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 0.5 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5) faults.push(`overlap: ${a.name} / ${b.name}`); });
  const app = head.querySelector<HTMLElement>('.shell-app'), at = (q: string) => seen.find((e) => e.name.startsWith(q))?.r;
  // Menu and Find keep apart (audit-170-web's gap on #1134): the space between them, null where there is no Menu button.
  const menu = at('Menu'), find = at('Find'), gap = menu && find ? Math.round((find.left - menu.right) * 10) / 10 : null;
  return { height: Math.round(box.height), middles: [...new Set(seen.map((e) => Math.round((e.r.top + e.r.bottom) / 2 / 8)))].length, faults, names: seen.map((e) => e.name),
    gap, cut: app !== null && app.getBoundingClientRect().width > 1 && app.scrollWidth > app.clientWidth ? `${app.textContent} ${app.clientWidth}/${app.scrollWidth}` : null, side: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
test('1134 every role, one page of each of its apps, every width', async ({ browser, baseURL }) => {
  const gaps: Record<string, { least: number; where: string }> = {}, bad: string[] = [], cut = new Set<string>();
  for (const { key } of await builtInRoles()) {
    const context = await browser.newContext({ storageState: stateFor(key), baseURL: baseURL!, viewport: { width: 1280, height: 800 } }), page = await context.newPage(); await unread(page, 42);
    await page.goto('/'); await expect(page.getByRole('button', { name: 'Find' })).toBeVisible({ timeout: 20_000 }); await page.waitForTimeout(1000);
    const links = await page.locator('#main a[href^="/"]').evaluateAll((all) => [...new Set(all.map((a) => a.getAttribute('href')!.split('?')[0]!))]);
    const apps = [...new Map(links.map((l) => [l.split('/').slice(0, 2).join('/'), l])).values()], wide: Record<string, number> = {};
    for (const path of ['/', ...apps, '/approvals']) {
      await page.setViewportSize({ width: 1280, height: 800 }); await page.goto(path); await expect(page.locator('.shell-header .bell-count')).toHaveText('42', { timeout: 20_000 }); await page.waitForTimeout(500);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(60); const b = await bar(page);
        if (b.gap !== null) { if (b.gap < (gaps[width]?.least ?? 1e9)) gaps[width] = { least: b.gap, where: `${key} ${path}` }; if (b.gap < 4) bad.push(`${key} ${path} ${width}: Menu and Find ${b.gap} px apart`); }
        if (width > 1024) { wide[width] = Math.max(wide[width] ?? 0, b.height); if (b.faults.length > 0) bad.push(`${key} ${path} ${width}: ${b.faults.join('; ')}`); continue; }
        if (b.cut !== null) cut.add(`${width}: ${b.cut}`);
        if (b.height >= 70 || b.middles > 1 || b.faults.length > 0 || b.side > 0) bad.push(`${key} ${path} ${width}: ${JSON.stringify(b)}`);
      }
    }
    say(key, { pages: ['/', ...apps, '/approvals'], heightsAbove1024: wide }); await context.close();
  }
  say('least space between Menu and Find', gaps); expect(Object.keys(gaps).map(Number)).toEqual(WIDTHS.filter((w) => w <= 1024)); say('app names cut short', [...cut]); say('faults', bad); expect(bad).toEqual([]);
});
test('1134 a tablet, light and dark: a long name, the bell, the menus, the keyboard, and a link of every page', async ({ page, baseURL }, info) => {
  const LONG = 'Venkatanarasimharajuvaripeta Chandrasekharan Subramanian'; await as(page, baseURL!, 'admin', LONG); await unread(page, 42);
  for (const theme of ['light', 'dark'] as const) for (const width of [700, 1000, 1100]) {
    await page.setViewportSize({ width, height: 900 }); await page.goto('/accounts/journal'); await showTheme(page, theme); await expect(page.locator('.bell-count')).toHaveText('42', { timeout: 20_000 });
    const b = await bar(page); say(`long name, ${theme}, ${width}`, b); await page.screenshot({ path: `shots/o1134-${info.project.name}-${theme}-${width}.png`, clip: { x: 0, y: 0, width, height: 260 } });
    expect(b.faults).toEqual([]); if (width <= 1024) { expect(b.height).toBeLessThan(70); expect(b.middles).toBe(1); } await expectAccessible(page);
  }
  await page.setViewportSize({ width: 768, height: 900 }); await page.goto('/accounts/journal');
  // Hidden words are still said: the bell keeps its name, the person theirs.
  const bell = page.getByRole('button', { name: 'Notifications 42 unread' }); await expect(bell).toBeVisible(); await expect(page.locator('.shell-user-name')).toContainText(LONG);
  const walk: string[] = []; await page.locator('.shell-apps').focus(); for (let i = 0; i < 6; i++) { walk.push(await focused(page)); const ring = await page.evaluate(() => { const e = document.activeElement!, r = e.getBoundingClientRect(); return { w: r.width, h: r.height, inBar: e.closest('.shell-header') !== null, out: getComputedStyle(e).outlineStyle }; }); if (ring.inBar) { expect(ring.w).toBeGreaterThanOrEqual(24); expect(ring.h).toBeGreaterThanOrEqual(24); if (i > 0) expect(ring.out, walk.at(-1)).not.toBe('none'); } await page.keyboard.press('Tab'); } say('Tab order', walk);
  await bell.click(); await expect(page.getByRole('dialog', { name: 'Your notifications' })).toBeVisible(); await page.keyboard.press('Escape'); await expect(bell).toBeFocused();
  const menu = page.locator('.shell-menu-button button'); await menu.click(); await expect(page.getByRole('menu')).toBeVisible(); const box = (await page.getByRole('menu').boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(768); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Account menu for / }).click(); await expect(page.getByRole('menu')).toContainText(LONG); await page.keyboard.press('Escape');
});
