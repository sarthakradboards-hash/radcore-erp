// Test round only, never merged: four screens the sweep looked at too lightly (coordinator, 1 Jan). GSTR-1's tables on a phone, the
// profit line of Profit and loss, the leads board on a laptop, and a record's tabs at 320 px. Made-up data.
import { randomInt } from 'node:crypto';
import type { Page } from '@playwright/test';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { LEAD_STAGES } from '../packages/lib-crm/src/contract.ts';
import { expect, test } from './fixtures.ts';
import { call, main, seedSales, sql, today } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 300_000 });
const say = (what: string, v: unknown) => console.log(`O2703 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = async (page: Page, name: string) => { if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/o2703-${name}-${test.info().project.name}.png`, fullPage: true }); };
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
let s: Awaited<ReturnType<typeof seedSales>>, lead = '';
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const first14 = `27AAACE${randomInt(1000, 9999)}F1Z`; s = await seedSales(browser, baseURL!, first14 + gstinCheckChar(first14));
  const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    for (const [n, stage] of LEAD_STAGES.entries()) for (const name of [`Asha ${s.u} ${n}`, `Bela ${s.u} ${n} Kalyanasundaram Enterprises and Sporting Goods Private Limited`]) {
      const { id } = await call<{ id: string }>(c.request, 'post', '/leads', { phone: `9${randomInt(100_000_000, 999_999_999)}`, name, source: 'manual' }); if (n === 0) lead = id;
      // A seed only: the moves themselves are the journeys' to try.
      if (stage === 'lost') await sql("with r as (insert into radcore.lead_lost_reasons (label) values ($2) returning id) update radcore.leads set stage = 'lost', lost_reason_id = (select id from r) where id = $1", [id, `E2E lost ${name}`.slice(0, 60)], true);
      else if (stage !== 'new') await sql('update radcore.leads set stage = $2 where id = $1', [id, stage], true);
    }
  } finally { await c.close(); }
});

test('GSTR-1 on a phone, opened so and turned', async ({ page }) => {
  const url = `/accounts/gst/gstr1?month=${today.slice(0, 7)}`, bad: string[] = [];
  const read = async (at: string) => {
    const r = await page.evaluate(async () => {
      let frames = 0, on = true; const tick = () => { frames += 1; if (on) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
      await new Promise((d) => setTimeout(d, 300)); on = false;
      const all = [...document.querySelectorAll('#main .kit-table')];
      return { frames, tables: all.length, cards: all.filter((e) => e.classList.contains('kit-table-carded')).length, stacks: all.filter((e) => e.classList.contains('kit-table-stack')).length, box: all.map((e) => e.clientWidth)[0], swipe: Math.max(0, ...[...document.querySelectorAll('#main .kit-table-scroll')].map((e) => e.scrollWidth - e.clientWidth)) };
    });
    say(at, r); if (r.swipe > 1) bad.push(`${at}: ${r.swipe} px`);
  };
  for (let n = 1; n <= 4; n += 1) {
    await page.setViewportSize({ width: 320, height: 800 }); await page.goto(url); await expect(main(page).getByText(s.open.number).first()).toBeVisible({ timeout: 30_000 }); await page.waitForTimeout(300); await read(`${n}: opened at 320`);
    await page.setViewportSize({ width: 1280, height: 800 }); await page.goto(url); await expect(main(page).getByText(s.open.number).first()).toBeVisible({ timeout: 30_000 });
    await page.setViewportSize({ width: 320, height: 800 }); await page.waitForTimeout(200); await read(`${n}: narrowed at once`); await page.waitForTimeout(3000); await read(`${n}: narrowed, 3 s on`);
    await page.setViewportSize({ width: 390, height: 800 }); await page.waitForTimeout(500); await read(`${n}: then 390`);
  }
  expect(bad).toEqual([]);
});

test('a customer’s tabs at 320 px: how much of the chosen title is out of view', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 }); await page.goto(`/admin/parties/${s.dealerId}`);
  const tabs = main(page).getByRole('tablist').last().getByRole('tab'); await tabs.first().click(); const n = await tabs.count(), out: { title: string; soon: number[]; later: number[] }[] = [];
  const hidden = (i: number) => tabs.nth(i).evaluate((e) => { const r = e.getBoundingClientRect(), l = e.closest('[role="tablist"]')!.getBoundingClientRect(), w = document.createRange(); w.selectNodeContents(e); const t = w.getBoundingClientRect(); return [l.left - r.left, r.right - l.right, l.left - t.left, t.right - l.right].map((x) => Math.round(Math.max(0, x) * 10) / 10); });
  for (let i = 0; i < n; i += 1) { if (i > 0) await page.keyboard.press('ArrowRight'); await expect(tabs.nth(i)).toBeFocused(); await page.waitForTimeout(120); const soon = await hidden(i); await page.waitForTimeout(800); out.push({ title: (await tabs.nth(i).innerText()).trim(), soon, later: await hidden(i) }); if (i === 5) await shot(page, 'tabs'); }
  say('tabs: box left, box right, words left, words right', out);
  expect(out.filter((x) => x.later[2]! > 1 || x.later[3]! > 1)).toEqual([]);
});
