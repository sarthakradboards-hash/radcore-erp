// Test round only, never merged: four screens the sweep looked at too lightly (coordinator, 1 Jan). GSTR-1's tables on a phone, the
// profit line of Profit and loss, the leads board on a laptop, and a record's tabs at 320 px. Made-up data.
import { randomInt } from 'node:crypto';
import type { Page } from '@playwright/test';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { LEAD_STAGES } from '../packages/lib-crm/src/contract.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { call, main, seedSales, showTheme, sql, today } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 300_000 });
const say = (what: string, v: unknown) => console.log(`O2701 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = async (page: Page, name: string) => { if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/o2701-${name}-${test.info().project.name}.png`, fullPage: true }); };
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

test('GSTR-1’s tables are read without a swipe on a phone', async ({ page }) => {
  await page.goto(`/accounts/gst/gstr1?month=${today.slice(0, 7)}`); await expect(main(page).getByText(s.open.number).first()).toBeVisible({ timeout: 30_000 });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200);
    const tables = await main(page).locator('table').evaluateAll((all) => all.map((t) => { const box = t.closest('.kit-table-scroll') ?? t.parentElement!; return { caption: (t.querySelector('caption')?.textContent ?? '').slice(0, 50), rows: t.querySelectorAll('tbody tr').length, swipe: box.scrollWidth - box.clientWidth }; }));
    say(`GSTR-1, ${width}`, tables); expect(tables.length).toBeGreaterThanOrEqual(10); expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect.soft(tables.filter((t) => t.swipe > 1), `swiped at ${width}`).toEqual([]); await shot(page, `gstr1-${width}`);
  }
  for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); await expectAccessible(page); }
});

test('Profit and loss: the profit is income less expenses, and is read as the total', async ({ page }) => {
  await page.goto('/accounts/reports/profit-and-loss'); const line = main(page).getByText(/^(Net )?(Profit|Loss)\b.*₹/).last(); await expect(line).toBeVisible({ timeout: 30_000 });
  const paise = (x: string) => { const m = /(-|−|\()?₹\s?(-|−)?([\d,]+\.\d\d)/.exec(x)!; return (m[1] ?? m[2] ? -1 : 1) * Math.round(Number(m[3]!.replaceAll(',', '')) * 100); };
  const feet = (await main(page).locator('tfoot tr').allInnerTexts()).filter((x) => x.includes('₹')).map(paise), text = await line.innerText(); say('profit and loss', { feet, text });
  expect(feet.length).toBeGreaterThanOrEqual(2); expect(paise(text)).toBe(feet[0]! - feet[1]!);
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200); expect(await sideways(page)).toBeLessThanOrEqual(0);
    say(`profit line, ${width}`, await line.evaluate((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(), f = [...document.querySelectorAll('#main tfoot td')].at(-1)?.getBoundingClientRect(); return { weight: c.fontWeight, size: c.fontSize, right: Math.round(r.right), totalsRight: f === undefined ? null : Math.round(f.right), high: Math.round(r.height) }; })); await shot(page, `pl-${width}`);
  }
  for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); await expectAccessible(page); }
});

test('the leads board on a laptop: every stage in view, nothing cut', async ({ page }) => {
  await page.goto('/crm/board'); await expect(main(page).getByRole('link', { name: `Asha ${s.u} 0` })).toBeVisible({ timeout: 30_000 });
  for (const width of [1366, 1280]) {
    await page.setViewportSize({ width, height: 768 }); await page.waitForTimeout(250);
    const b = await page.evaluate(() => { const board = document.querySelector<HTMLElement>('.board')!; return { past: board.scrollWidth - board.clientWidth, columns: [...board.querySelectorAll<HTMLElement>('[data-stage]')].map((c) => { const r = c.getBoundingClientRect(); return { stage: c.dataset['stage'], w: Math.round(r.width), right: Math.round(r.right), cut: [...c.querySelectorAll<HTMLElement>('a, h2, button, p')].filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => (e.textContent ?? '').slice(0, 30)) }; }) }; });
    say(`board, ${width}`, b); expect(b.columns).toHaveLength(LEAD_STAGES.length); expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect.soft(b.past, `the board runs past the screen at ${width}`).toBeLessThanOrEqual(1); expect.soft(b.columns.flatMap((c) => c.cut), `cut at ${width}`).toEqual([]); if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/o2701-board-${width}-${test.info().project.name}.png` });
  }
  for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); await expectAccessible(page); }
});

test('a record’s tabs at 320 px: each title whole, and in view when it is chosen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 }); let seen = 0;
  for (const path of [`/crm/leads/${lead}`, `/sales/invoices/${s.open.id}`, `/admin/parties/${s.dealerId}`, '/dashboard', '/dashboard/sales', '/dashboard/accounts', '/dashboard/stores', '/dashboard/hr', '/admin/audit']) {
    await page.goto(path); const tabs = main(page).getByRole('tablist').last().getByRole('tab'); // a page may hold one set in another: the arrows keep to theirs
    await tabs.first().waitFor({ timeout: 15_000 }).catch(() => undefined); const n = await tabs.count(); if (n === 0) { say(`no tabs, ${path}`, page.url()); continue; } seen++;
    await tabs.first().click(); const out: unknown[] = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) await page.keyboard.press('ArrowRight'); await expect(tabs.nth(i)).toBeFocused(); await page.waitForTimeout(120);
      out.push(await tabs.nth(i).evaluate((e) => { const r = e.getBoundingClientRect(), l = e.closest('[role="tablist"]')!.getBoundingClientRect(); return { title: (e.textContent ?? '').trim(), w: Math.round(r.width), h: Math.round(r.height), cut: e.scrollWidth > e.clientWidth + 1 || r.left < Math.max(0, l.left) - 1 || r.right > Math.min(innerWidth, l.right) + 1 }; }));
    }
    say(`tabs, ${path}`, out); expect.soft(out.filter((x) => (x as { cut: boolean }).cut), path).toEqual([]); expect.soft(await sideways(page), path).toBeLessThanOrEqual(0); if (path.includes('/leads/') || path.includes('/parties/')) await shot(page, `tabs-${path.split('/')[2]}`);
  }
  expect(seen).toBeGreaterThanOrEqual(5);
});
// #1211: Apply and Undo end at the right edge of their table, or of the card on a phone, and under their heading on a wide screen.
test('To pay: a supplier’s credits have Apply and Undo at the right edge', async ({ page }) => {
  const ID = '00000000-0000-4000-8000-000000001211', money = '1234567.89';
  const json = { party: { id: ID, name: 'Made-up Ravi', creditDays: 30 }, outstanding: money, overdue: money, dueThisWeek: money, oldestDue: '2026-03-17', notOnABill: money, advances: money,
    bills: [{ table: 'purchase_bills', id: ID, entryNumber: 'JV/26-27/0000277', number: 'BILL/26-27/0000277', date: '2026-02-15', due: '2026-03-17', overdue: true, amount: money, paid: money, open: money }],
    credits: [{ table: 'supplier_returns', id: ID, entryNumber: 'JV/26-27/0000278', number: 'DN/26-27/0000278', date: '2026-02-15', amount: money, left: money }],
    applied: [{ id: ID, creditTable: 'supplier_returns', creditId: ID, creditNumber: 'DN/26-27/0000278', creditEntryNumber: 'JV/26-27/0000278', documentTable: 'purchase_bills', documentId: ID,
      documentNumber: 'BILL/26-27/0000277', documentEntryNumber: 'JV/26-27/0000277', amount: money, date: '2026-02-15' }] };
  await page.route(`**/api/to-pay/${ID}`, (r) => r.fulfill({ json }));
  await page.goto(`/accounts/to-pay/${ID}`);
  for (const width of [1366, 1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of [/^Apply/, /^Undo/]) {
      const button = page.locator('.to-pay-credits').getByRole('button', { name });
      await expect(button).toBeVisible();
      const at = await button.evaluate((b) => {
        const right = (e: Element) => e.getBoundingClientRect().right, style = getComputedStyle(b.closest(innerWidth > 768 ? 'td' : 'tr')!);
        const head = [...b.closest('table')!.querySelectorAll('th')].filter((h) => h.checkVisibility()).at(-1)!;
        return { short: Math.round(right(b.closest('tr')!) - parseFloat(style.paddingRight) - right(b)), head: getComputedStyle(head).textAlign };
      });
      say(`to pay ${width} ${name.source}`, at);
      expect.soft(Math.abs(at.short), `${width} ${name.source}`).toBeLessThanOrEqual(1);
      expect.soft(at.head).toBe('end');
    }
    expect.soft(await sideways(page), `${width}`).toBeLessThanOrEqual(0);
    await shot(page, `to-pay-${width}`);
  }
  await expectAccessible(page);
  await showTheme(page, 'dark');
  await expectAccessible(page);
  await shot(page, 'to-pay-320-dark');
});
