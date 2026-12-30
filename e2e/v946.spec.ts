// Test round only, never merged (RAD-277, #946): long names never widen Hiring, the dashboards or a screen with a toolbar. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { contractFor, fake, loadContracts } from './fakes924.ts';
import { main, sql } from './o3.ts';
import { ids, seed } from './o250.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, expectedStatuses: [400, 403, 404, 409, 422, 500] });
const N = (what: string, v: unknown) => console.log(`V946 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const LONG = 'Senior electric scooter and rickshaw service mechanic for the Pimpri-Chinchwad', SHOP = 'Shree Balaji Electricals and Hardware Trading Company Private Limited, Pimpri-Chinchwad';
const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const settled = async (p: Page) => { await expect(main(p)).toBeVisible({ timeout: 20_000 }); await p.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => undefined); };
// In WebKit Playwright's own picture adds an inline style, which the page's rules refuse: those lines are the test's, not the app's.
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, name: string) => { const had = said.length; await p.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true }); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
/** Anything on the page that sticks out of the screen without a box of its own to scroll in. */
const out = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('#main *')].filter((e) => e.checkVisibility() && !e.closest('.visually-hidden, .dash-scroll, .kit-table-scroll, .kit-tabs, svg') && e.getBoundingClientRect().width > 1 && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`).slice(0, 4));
let opening = '';
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); await seed(browser, baseURL!);
  await sql('update radcore.locations set name = $2 where id = $1', [ids.store, SHOP], true);
  await sql('insert into radcore.openings (title) values ($1)', [LONG], true); opening = String((await sql('select id from radcore.openings where title = $1 order by created_at desc limit 1', [LONG]))[0]!['id']);
  await sql("insert into radcore.applicants (opening_id, name, phone, stage) values ($1, $2, '9876500001', 'interview')", [opening, `${SHOP} Applicant`], true);
});
test('946-1 real long names: the stores dashboard', async ({ page }) => {
  test.setTimeout(120_000);
  for (const width of [320, 360, 768, 1366]) {
    await page.setViewportSize({ width, height: 740 }); await page.goto('/dashboard/stores'); await settled(page); const row = main(page).locator('.dash-legend-list li').filter({ hasText: 'Shree Balaji' }).first(); await expect(row).toBeVisible();
    N(`stores ${width}`, { side: await sideways(page), out: await out(page), row: await row.evaluate((li) => { const box = li.getBoundingClientRect(), card = li.closest('.dash-card')!.getBoundingClientRect(), sw = li.querySelector('.dash-swatch')!.getBoundingClientRect(), b = li.querySelector('b')!.getBoundingClientRect(), g = document.createRange(); g.selectNode(li.childNodes[1]!); const n = g.getClientRects()[0]!; return { high: Math.round(box.height), wide: Math.round(box.width), swatchAboveName: Math.round(n.top - sw.top), amountIn: b.right <= card.right + 1, amountLines: Math.round(b.height) }; }) });
    expect(await sideways(page), `${width}`).toBeLessThanOrEqual(0); expect(await out(page), `${width}`).toEqual([]); await expectAccessible(page); await shot(page, `stores-${width}`);
  }
});
test('946-5 real rows, for a person who may not see costs: the hidden values do not widen the page', async ({ page, baseURL }) => {
  await seedRole('x_stores_masked', 'E2E stores without costs', ['session:read', 'stock:read', 'locations:read']); const a = await apiSignIn(baseURL!, (await seedPerson('x_stores_masked')).email); await page.context().addCookies((await a.storageState()).cookies); await a.dispose(); const wide: number[] = [];
  for (const width of [320, 360, 768]) { await page.setViewportSize({ width, height: 740 }); await page.goto('/dashboard/stores'); await settled(page); await expect(main(page).locator('.dash-table').getByText('Hidden').first()).toBeAttached(); wide.push(await sideways(page)); }
  N('stores without costs, sideways at 320, 360, 768', wide); await shot(page, 'stores-hidden'); expect(Math.max(...wide)).toBeLessThanOrEqual(0);
});
test('946-2 real long names: Hiring, its opening box and its buttons', async ({ page }) => {
  test.setTimeout(120_000);
  for (const width of [320, 360, 768, 1366]) {
    await page.setViewportSize({ width, height: 740 }); await page.goto('/hr/hiring'); await settled(page); const box = main(page).getByRole('combobox', { name: 'Opening' }); await box.selectOption(opening); await expect(main(page).getByText('Shree Balaji').first()).toBeVisible();
    const b = (await box.boundingBox())!; N(`hiring ${width}`, { side: await sideways(page), out: await out(page), select: [Math.round(b.x), Math.round(b.width), Math.round(b.height)] });
    expect(await sideways(page), `${width}`).toBeLessThanOrEqual(0); expect(await out(page), `${width}`).toEqual([]); expect(b.width).toBeGreaterThan(200); expect(b.height).toBeGreaterThanOrEqual(24);
    await box.focus(); await expect(box).toBeFocused(); await expectAccessible(page); await shot(page, `hiring-${width}`);
  }
});
const SCREENS = ['/', '/dashboard/sales', '/dashboard/accounts', '/dashboard/hr', '/dashboard/stores', '/accounts/bank', '/accounts/bank/reconciliation', '/accounts/journal', '/accounts/tds', '/accounts/tds/rates', '/accounts/transfers', '/admin/audit', '/admin/discount-limits', '/admin/gst-rates', '/admin/items', '/admin/locations', '/admin/po-limits', '/admin/price-lists', '/admin/rcm-rules', '/admin/roles', '/admin/sessions', '/admin/users', '/admin/workshop/parts',
  '/crm/ad-spend', '/crm/board', '/crm/campaigns', '/crm/leads', '/crm/set-aside', '/crm/sources', '/hr/employees', '/hr/hiring', '/sales/online-orders', '/sales/test-rides', '/stock/job-work/receipts', '/stock/on-hand', '/stock/units', '/tasks', '/tasks/assets', '/tasks/routines', '/workshop/register'];
test('946-3 made-up long names: no dashboard and no screen with a toolbar is wider than the screen', async ({ page, pageProblems }) => {
  test.setTimeout(600_000); const contracts = await loadContracts(), found: string[] = [];
  await page.route(/\/api\//, async (route) => { const path = new URL(route.request().url()).pathname.replace(/^\/api/, ''); if (route.request().method() !== 'GET' || /^\/(me|admin\/permissions|number-series|settings|notifications.*)$|\/pdf$/.test(path)) return route.fallback(); const c = contractFor(contracts, path); return c === undefined ? route.fallback() : route.fulfill({ json: fake(c.output) as object }); });
  for (const path of SCREENS) {
    await page.setViewportSize({ width: 320, height: 740 }); await page.goto(path); await settled(page); if (await page.getByRole('heading', { name: /not found|went wrong/i }).count() > 0) { N(`${path} did not open`, await main(page).innerText().then((x) => x.slice(0, 80))); continue; }
    for (const width of [320, 360, 768, 1366]) {
      await page.setViewportSize({ width, height: 740 }); const side = await sideways(page), narrow = await main(page).locator('.admin-toolbar > label > select').evaluateAll((all) => all.filter((e) => e.checkVisibility() && e.getBoundingClientRect().width < 90).map((e) => `${e.closest('label')?.textContent?.slice(0, 20)} ${Math.round(e.getBoundingClientRect().width)}px`));
      if (side > 0) found.push(`${path} ${width}: sideways ${side}px ${(await out(page)).join(' ; ')}`); if (narrow.length > 0) N(`${path} ${width} narrow select`, narrow);
    }
  }
  if (pageProblems.length > 0) N('console, with made-up values', [...new Set(pageProblems)].map((x) => x.slice(0, 120)).slice(0, 5)); pageProblems.length = 0; N('sideways', found); expect(found).toEqual([]);
});
test('946-4 the new words: a save without its key, and the same key for another save', async ({ page, baseURL }) => {
  await page.goto('/hr/hiring'); const post = (title: string, key?: string) => page.request.post('/api/hr/openings', { data: { title }, headers: { origin: baseURL!, ...(key === undefined ? {} : { 'idempotency-key': key }) } });
  const none = await post('V946 no key'), key = crypto.randomUUID(), one = await post(`V946 ${key.slice(0, 8)}`, key), two = await post('V946 another', key); const words = [none, two].map(async (r) => ((await r.json()) as { message: string }).message);
  expect(none.status()).toBeGreaterThanOrEqual(400); expect(one.ok()).toBe(true); expect(two.status()).toBeGreaterThanOrEqual(400);
  expect(await Promise.all(words)).toEqual(['Something was missing from this request. Reload the page and try again.', 'This page has already sent a different save. Reload the page and check what was saved before trying again.']);
  expect((await sql("select count(*)::int as n from radcore.openings where title in ('V946 no key', 'V946 another')"))[0]!['n']).toBe(0);
});
