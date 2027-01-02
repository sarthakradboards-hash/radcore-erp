// Scratch (radcore-erp#1287): ui's fixes for the sweep's faults. Made-up data.
import { randomInt } from 'node:crypto';
import { formatDate } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, test } from './fixtures.ts';
import { btn, call, earlier, enc, main, seedSales, today } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 300_000 });
const say = (what: string, v: unknown) => console.log(`O2707 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let s: Awaited<ReturnType<typeof seedSales>>;
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const first14 = `27AAACE${randomInt(1000, 9999)}F1Z`; s = await seedSales(browser, baseURL!, first14 + gstinCheckChar(first14));
  // More than five rows, so a tab's table has its filter box.
  const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try { for (let i = 0; i < 7; i += 1) await call(c.request, 'post', '/sales/orders', { partyId: s.dealerId, businessDate: today, notes: null, lines: [{ itemId: s.itemId, qty: '1', rate: '1000.00', discountPercent: '0' }] }); } finally { await c.close(); }
});

test('a customer’s tabs at 320 px, by arrow key and by tap, and each tab’s filter box', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 }); await page.goto(`/admin/parties/${s.dealerId}`);
  const list = main(page).getByRole('tablist').last(), tabs = list.getByRole('tab'); await tabs.first().click(); const n = await tabs.count();
  // How far the chosen title's words stick out on the left and right, by px.
  const out = (i: number) => tabs.nth(i).evaluate((e) => { const l = e.closest('[role="tablist"]')!.getBoundingClientRect(), w = document.createRange(); w.selectNodeContents(e); const t = w.getBoundingClientRect();
    return Math.round(Math.max(0, l.left - t.left, t.right - l.right, -t.left, t.right - innerWidth)); });
  const filter = () => main(page).getByRole('tabpanel').last().evaluate((p) => {
    const i = p.querySelector('input[type="search"]'); if (i === null) return 'no filter box'; const b = i.getBoundingClientRect(), bar = p.closest('.admin-tabs')!.querySelector('[role="tablist"]')!.getBoundingClientRect();
    const next = p.querySelector('.kit-table-scroll')?.getBoundingClientRect();
    return { left: Math.round(b.left), right: Math.round(b.right), underTabs: Math.round(b.top - bar.bottom), tableUnder: next === undefined ? null : Math.round(next.top - b.bottom) };
  });
  const bad: string[] = [], keys: unknown[] = [];
  const check = async (how: string, i: number) => {
    await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true'); await page.waitForTimeout(700);
    const title = (await tabs.nth(i).innerText()).trim(), px = await out(i), box = await filter(), sideways = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    keys.push([how, title, px, box]); if (px > 1) bad.push(`${how} ${title}: ${px} px out of view`); if (sideways > 0) bad.push(`${how} ${title}: page ${sideways} px wide of the screen`);
    if (typeof box !== 'string' && (box.left < 0 || box.right > 320 || box.underTabs < 0 || (box.tableUnder ?? 0) < 0)) bad.push(`${how} ${title}: filter box ${JSON.stringify(box)}`);
  };
  for (let i = 0; i < n; i += 1) { if (i > 0) await page.keyboard.press('ArrowRight'); await check('right', i); }
  for (let i = n - 2; i >= 0; i -= 1) { await page.keyboard.press('ArrowLeft'); await check('left', i); }
  // A tap where the next title first shows, as far as it shows.
  for (let i = 1; i < n; i += 1) {
    const at = await tabs.nth(i).evaluate((e) => { const r = e.getBoundingClientRect(), l = e.closest('[role="tablist"]')!.getBoundingClientRect(), right = Math.min(r.right, l.right, innerWidth); return right - r.left < 6 ? null : { x: (r.left + right) / 2, y: (r.top + r.bottom) / 2 }; });
    if (at === null) { say('tap: next title not in sight at all', i); await tabs.nth(i).click(); } else await page.mouse.click(at.x, at.y);
    await check('tap', i);
  }
  say('tabs: how, title, px out of view, filter box', keys); say('bad', bad);
  expect(bad).toEqual([]);
});

test('the Month box stands clear of the commission table', async ({ page }) => {
  const gaps: unknown[] = []; let least = 99;
  for (const width of [1280, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 }); await page.goto('/accounts/agents');
    const month = main(page).getByLabel(/^Month/); await expect(month).toBeVisible();
    await expect(main(page).locator('.kit-field + .kit-table')).toBeVisible();
    const g = await main(page).locator('.kit-field + .kit-table').evaluate((t) => Math.round(t.getBoundingClientRect().top - t.previousElementSibling!.getBoundingClientRect().bottom));
    gaps.push([width, g]); least = Math.min(least, g);
  }
  say('px between the Month box and the table', gaps); expect(least).toBeGreaterThanOrEqual(8);
});

test('a return dated too early is told the day that works', async ({ page, pageProblems }) => {
  const got = await call<{ items: { id: string; number: string | null; businessDate: string; status: string }[] }>(page.request, 'get', `/sales/deliveries?input=${enc({ filter: { partyId: s.dealerId }, limit: 50 })}`);
  const d = got.items.find((x) => x.status === 'posted' && x.businessDate === today)!; expect(d).toBeTruthy();
  await page.goto(`/sales/delivery-returns/new?deliveryId=${d.id}`);
  const place = main(page).getByLabel(/^Return to/); await expect(place).toBeVisible(); await place.selectOption({ index: 1 });
  await main(page).getByLabel(/^Date/).fill(earlier);
  await main(page).getByLabel('Why the goods came back').fill('E2E: the buyer changed their mind');
  await main(page).getByLabel(/^Quantity/).first().fill('1');
  const batch = main(page).getByRole('group', { name: 'Back into these batches' }).getByRole('textbox').first(); await expect(batch).toBeVisible(); await batch.fill('1');
  await btn(page, 'Save the return').click();
  const alerts = main(page).getByRole('alert'); await expect(alerts.first()).toBeVisible(); const words = (await main(page).getByRole('form').innerText()).split('\n').filter((l) => /dated|cancelled|before/i.test(l));
  say('a return dated too early', { alerts: await alerts.allInnerTexts(), words });
  expect([...await alerts.allInnerTexts(), ...words].join(' ')).toContain(formatDate(today));
  pageProblems.splice(0);
});
