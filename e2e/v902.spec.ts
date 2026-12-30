// Test round only, never merged (RAD-277, #902): one heading, no two regions of one name, no nameless column. Made-up data.
import { readdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { call, main, seedSales, today } from './o3.ts';
import { behind } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), expectedStatuses: [403, 404, 422], actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V902 ${what} => ${JSON.stringify(v)}`);
const app = new URL('../apps/web/app/(app)/', import.meta.url);
const pages = (readdirSync(app, { recursive: true }) as string[]).map((p) => p.replaceAll('\\', '/')).filter((p) => /(^|\/)page\.tsx$/.test(p) && !p.includes('[')).map((p) => `/${p.replace(/\/?page\.tsx$/, '')}`).sort();
const look = async (p: Page, path: string) => {
  await p.goto(path); await expect(main(p)).toBeVisible({ timeout: 20_000 }); await p.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => undefined);
  return p.evaluate(() => {
    const seen = (e: Element) => e.getClientRects().length > 0, name = (e: Element) => (e.getAttribute('aria-label') ?? (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((i) => document.getElementById(i)?.textContent ?? '').join(' ')).trim();
    const regions = [...document.querySelectorAll('#main [role="region"], #main section[aria-label], #main section[aria-labelledby]')].filter(seen).map(name).filter((n) => n !== '');
    const groups = [...document.querySelectorAll('#main [role="group"].kit-table-scroll, #main [role="group"].dash-scroll')].filter(seen).map(name);
    const ths = [...document.querySelectorAll('#main th')].filter(seen);
    return { twice: [...new Set(regions.filter((n, i) => regions.indexOf(n) !== i))], groups, nameless: ths.filter((t) => t.textContent!.trim() === '' && !t.getAttribute('aria-label') && !t.querySelector('input,[aria-label]')).length, actions: ths.filter((t) => t.textContent!.trim() === 'Actions').length, h1: [...document.querySelectorAll('#main h1')].filter(seen).length, untabbed: [...document.querySelectorAll('#main .kit-table-scroll')].filter((e) => seen(e) && e.scrollWidth > e.clientWidth && (e as HTMLElement).tabIndex < 0).length };
  });
};
const bad = (path: string, r: Awaited<ReturnType<typeof look>>) => [...r.twice.map((n) => `${path}: two regions “${n}”`), ...(r.nameless > 0 ? [`${path}: ${r.nameless} nameless columns`] : []), ...(r.h1 !== 1 ? [`${path}: h1 x${r.h1}`] : []), ...(r.untabbed > 0 ? [`${path}: a scroller the keyboard can't reach`] : [])];
const size = Math.ceil(pages.length / 4);
for (let i = 0; i < 4; i += 1) test(`902 every page, part ${i + 1}`, async ({ page }) => {
  test.setTimeout(480_000); await page.setViewportSize({ width: 1366, height: 800 }); const found: string[] = []; const groups: string[] = [], actions: string[] = [];
  for (const path of pages.slice(i * size, i * size + size)) { const r = await look(page, path); found.push(...bad(path, r)); if (r.groups.length > 0) groups.push(`${path}: ${r.groups.join(' / ')}`); if (r.actions > 0) actions.push(`${path} x${r.actions}`); }
  N('found', found); N('tables named by their section', groups); N('Actions columns', actions); expect(found).toEqual([]);
});
test('902 the pages the sweep named: statement, a new bill with nothing to bill, a payslip link that fails', async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000); const s = await seedSales(browser, baseURL!);
  const order = await behind(browser, baseURL!, async (r) => (await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: s.supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: s.itemId, qty: '1', rate: '100' }] })).id);
  const found: string[] = [];
  for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 });
    for (const path of [`/accounts/collect/${s.dealerId}`, `/purchases/bills/new?orderId=${order}`]) { const r = await look(page, path); N(`${path.split('?')[0]} ${width}`, r); found.push(...bad(path, r)); await expectAccessible(page); }
    await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await expect(main(page).locator('.admin-notice')).toBeVisible(); N('new bill says', await main(page).innerText());
    await page.goto('/l/payslip'); await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible(); await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1); await expectAccessible(page); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); N(`payslip link ${width}`, await page.locator('body').innerText());
  }
  expect(found).toEqual([]);
});
