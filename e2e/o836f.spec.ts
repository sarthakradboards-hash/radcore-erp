// Test round only, never merged (RAD-277, #836): the amount box a payment just added puts the cursor in, against the bar at the foot, time after time. Made-up data.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { btn } from './o3.ts';
import { add, CHASSIS, customer, from, seed } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 280_000 });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const at = (p: Page) => p.evaluate(() => { const e = document.activeElement as HTMLElement, r = e.getBoundingClientRect(), s = document.querySelector('.kit-save-bar')!.getBoundingClientRect(), body = e.closest('.bill-body'); const hid = r.bottom > s.top + 1 && r.top < s.bottom && r.left < s.right && r.right > s.left ? Math.round(r.bottom - s.top) : 0;
  const x = r.left + r.width / 2, y = Math.min(r.bottom - 3, innerHeight - 1), top = document.elementFromPoint(x, y); return { hid, inBar: e.closest('.kit-save-bar') !== null, rows: document.querySelectorAll('.bill-pay').length, who: `${e.tagName} ${e.getAttribute('name') ?? e.getAttribute('aria-label') ?? e.textContent?.trim().slice(0, 30)}`, h: Math.round(r.height), page: Math.round(scrollY), inner: body === null ? null : Math.round(body.scrollTop), seen: top !== null && (e.contains(top) || top.contains(e)) }; });
for (const [w, h] of [[360, 740], [320, 640], [768, 1024], [1024, 768]] as const) test(`836f a payment just added at ${w}`, async ({ page }) => {
  const bad: Record<string, string[]> = {}; let n = 0; page.on('dialog', (d) => void d.accept());
  for (const screen of ['quick bill', 'new invoice'] as const) for (let i = 0; i < 4; i += 1) { await page.setViewportSize({ width: w, height: h });
    await page.goto(screen === 'quick bill' ? '/sales/quick-bill' : '/sales/invoices/new-items'); if (screen === 'new invoice') await customer(page, 'Customer'); await from(page); const l = await add(page, 'delivery'); await l.locator('.bill-pick input').first().fill('1'); if (i % 2 === 1) await page.waitForTimeout(1200); if (screen === 'quick bill') await btn(page, 'Go to payment').click();
    for (const b of ['Add cash', 'Add UPI', 'Add card']) { await btn(page, b).click(); const seen: string[] = []; for (const ms of [100, 400, 1500]) { await page.waitForTimeout(ms); const t = await at(page); seen.push(t.who.startsWith('INPUT payments') ? String(t.hid) : `${t.who.slice(0, 20)} rows ${t.rows}`); } n += 1; if (seen[2] !== '0') (bad[`${screen} ${w} ${b}`] ??= []).push(seen.join('>')); if (i === 0 && seen[2] !== '0') await page.screenshot({ path: `e2e/shots/836f-${test.info().project.name}-${w}-${screen.replace(' ', '-')}-${b.replace(' ', '-')}.png` }); } }
  console.log(`O836F ${test.info().project.name} at ${w}, of ${n} => ${JSON.stringify(bad)}`); expect(bad).toEqual({}); });
