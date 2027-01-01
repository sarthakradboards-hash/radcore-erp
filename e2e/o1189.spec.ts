// Test round only (#1189): one bar on Employees and Stock on hand, the jobs switch by the title, six stages on a laptop. Made-up rows.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { main } from './o3.ts';
import { item, seed, STORE, u } from './o250.ts';
import { stateFor } from './people.ts';
import { bothThemes, faults, r6, rows } from './rows.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 300_000 });
const say = (what: string, v: unknown) => console.log(`O1189 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/shots/o1189-${name}-${test.info().project.name}.png` });
const WIDTHS = [1366, 1280, 390, 320];
let made: Awaited<ReturnType<typeof rows>>;
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(400_000); await seed(browser, baseURL!); made = await rows(baseURL!); });
/** Every width: no fault, and a picture; dark at a laptop's and a phone's. */
async function looks(page: Page, name: string) {
  for (const width of WIDTHS) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250); const f = await faults(page); say(`${name}, ${width}`, f); expect.soft(f, `${name} at ${width}`).toEqual([]); await shot(page, `${name}-${width}`);
    if (width === 1366 || width === 390) { await bothThemes(page); await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark'; }); await shot(page, `${name}-${width}-dark`); await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light'; }); } }
}
test('Employees: one bar, no second title, search and Left work', async ({ page }) => {
  await page.goto('/hr/employees'); const search = main(page).getByRole('searchbox'); await expect(main(page).getByRole('link', { name: new RegExp(`^RW-${r6}`) }).first()).toBeVisible({ timeout: 30_000 }).catch(() => undefined);
  await looks(page, 'employees'); await page.setViewportSize({ width: 1366, height: 800 }); const caption = main(page).locator('caption'); say('the table’s own title', await caption.evaluateAll((c) => c.map((x) => [x.textContent, Math.round(x.getBoundingClientRect().width)])));
  await search.fill(`RW-${r6}-1`); await search.press('Enter'); await expect(main(page).getByRole('link', { name: `RW-${r6}-1`, exact: true })).toBeVisible(); await expect(main(page).getByRole('link', { name: `RW-${r6}-2`, exact: true })).toHaveCount(0);
  await search.fill(`nobody ${r6}`); await search.press('Enter'); await expect(main(page).getByRole('link', { name: new RegExp(`^RW-${r6}`) })).toHaveCount(0); say('nobody found', (await main(page).innerText()).slice(0, 300)); await shot(page, 'employees-none');
  await search.fill(''); await search.press('Enter'); await expect(main(page).getByRole('link', { name: new RegExp(`^RW-`) }).first()).toBeVisible(); await main(page).getByRole('button', { name: 'Left', exact: true }).click(); await expect(page).toHaveURL(/status=inactive/);
  await page.setViewportSize({ width: 390, height: 800 }); await page.waitForTimeout(200); say('on a phone', await main(page).getByRole('button').allInnerTexts());
});
test('Stock on hand: place in the bar, folded on a phone, by keyboard', async ({ page }) => {
  await page.goto('/stock/on-hand'); const mine = main(page).locator('tbody tr').filter({ hasText: u }).first(); await expect(mine).toBeVisible({ timeout: 30_000 }); await looks(page, 'on-hand');
  await page.setViewportSize({ width: 1366, height: 800 }); const place = main(page).getByRole('combobox', { name: 'Place', exact: true }), search = main(page).getByRole('searchbox', { name: 'Item’s SKU or name' }); const [a, b] = [(await search.boundingBox())!, (await place.boundingBox())!]; say('bar at 1366', { search: a, place: b }); expect(Math.abs(a.y + a.height / 2 - b.y - b.height / 2)).toBeLessThan(6);
  // The bar's own box finds a batch among the rows on the screen: only one item holds B9.
  const rowsBox = main(page).locator('.kit-table-filter input'); await expect(rowsBox).toBeVisible(); await rowsBox.focus(); await page.keyboard.type('B9 ('); const left = main(page).locator('tbody tr').filter({ visible: true }); await expect(left).toHaveCount(1); await expect(left).toContainText('B9 (5)'); await shot(page, 'on-hand-batch'); await rowsBox.fill('');
  await place.selectOption({ label: STORE }); await expect(mine).toBeVisible(); await expect.poll(async () => new Set((await main(page).locator('tbody td[data-col="place"]').allInnerTexts()).map((x) => x.trim())).size).toBe(1);
  // On a phone the chosen place is behind Filters, which has to say that something is chosen.
  await page.setViewportSize({ width: 390, height: 800 }); const filters = main(page).getByRole('button', { name: /^Filters/ }); await expect(place).toBeHidden(); say('Filters, a place chosen', [await filters.innerText(), await filters.getAttribute('aria-label'), await filters.getAttribute('aria-expanded')]);
  await search.focus(); await page.keyboard.press('Tab'); for (let i = 0; i < 3 && !(await filters.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('Tab'); await expect(filters).toBeFocused(); await page.keyboard.press('Enter'); await expect(place).toBeVisible(); expect(await faults(page)).toEqual([]); await shot(page, 'on-hand-390-open');
  await page.setViewportSize({ width: 320, height: 800 }); await page.waitForTimeout(150); expect(await faults(page)).toEqual([]); await shot(page, 'on-hand-320-open'); await place.selectOption(''); await search.fill(item('plain').name); await search.press('Enter'); await expect(main(page).getByText(item('plain').name).first()).toBeVisible();
  say('a card’s words on a phone', (await main(page).locator('tbody tr').first().innerText()).replace(/\s+/g, ' '));
});
test('Workshop jobs: the switch stands by the title at every width, and works', async ({ page }) => {
  await page.goto('/workshop/jobs'); await expect(main(page).getByRole('link', { name: made.jobs[0]! })).toBeVisible({ timeout: 30_000 }); await looks(page, 'jobs');
  for (const width of WIDTHS) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150); const board = main(page).getByRole('link', { name: 'Board', exact: true }); await expect(board).toHaveCount(1); await expect(board).toBeInViewport({ ratio: 1 }); const h = (await main(page).getByRole('heading', { level: 1 }).boundingBox())!, s = (await board.boundingBox())!, row = (await main(page).getByRole('link', { name: made.jobs[0]! }).boundingBox())!; say(`switch, ${width}`, { title: Math.round(h.y), switch: Math.round(s.y), list: Math.round(row.y) }); expect(s.y).toBeLessThan(row.y); }
  const board = main(page).getByRole('link', { name: 'Board', exact: true }); await board.focus(); await page.keyboard.press('Enter'); await expect(page).toHaveURL(/\/workshop\/jobs\/board$/); await expect(main(page).getByRole('link', { name: new RegExp(made.jobs[0]!) }).first()).toBeVisible({ timeout: 30_000 }); await looks(page, 'jobs-board');
  await main(page).getByRole('link', { name: 'List', exact: true }).click(); await expect(page).toHaveURL(/\/workshop\/jobs$/);
});
const columns = (page: Page) => page.evaluate(() => { const b = document.querySelector<HTMLElement>('.board')!; return { past: b.scrollWidth - b.clientWidth, cols: [...b.querySelectorAll<HTMLElement>('.board-column')].map((c) => { const q = c.getBoundingClientRect(); return { stage: c.dataset['stage'], w: Math.round(q.width), right: Math.round(q.right), cut: [...c.querySelectorAll<HTMLElement>('a, h2, button, p, input')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > q.right + 1).map((e) => (e.textContent ?? '').slice(0, 30)) }; }) }; });
test('the leads board: six stages at 1280 and 1366, a move by keyboard, Quick add in a narrow column', async ({ page }) => {
  await page.goto('/crm/board'); await expect(main(page).getByRole('link', { name: `Asha ${r6} 0` })).toBeVisible({ timeout: 30_000 }); await looks(page, 'board');
  for (const width of [1366, 1280, 1279, 1024]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200); const c = await columns(page); say(`columns, ${width}`, c); expect(c.cols).toHaveLength(6); expect.soft(c.cols.flatMap((x) => x.cut), `cut at ${width}`).toEqual([]); if (width >= 1280) { expect(c.past).toBeLessThanOrEqual(0); expect(c.cols.every((x) => x.right <= width)).toBe(true); } }
  await page.setViewportSize({ width: 1280, height: 800 }); await main(page).getByRole('button', { name: 'Quick add' }).click(); await page.waitForTimeout(200); expect.soft((await columns(page)).cols.flatMap((x) => x.cut)).toEqual([]); expect.soft(await faults(page)).toEqual([]); await shot(page, 'board-1280-quick-add'); await main(page).getByRole('button', { name: 'Cancel' }).click();
  const move = main(page).getByRole('button', { name: new RegExp(`Asha ${r6} 0$`) }); await move.focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('menuitem', { name: 'Move to Contacted' })).toBeFocused(); await shot(page, 'board-1280-menu'); await page.keyboard.press('Enter'); await expect(page.locator('[data-stage="contacted"]').getByRole('link', { name: `Asha ${r6} 0` })).toBeVisible();
});
