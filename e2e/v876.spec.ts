// Test round only, never merged (RAD-277, #876): dates, amounts and numbers stay whole in lists, ledgers and records. Made-up data.
import type { Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { batchId, behind, ids, item, seed, sell } from './o250.ts';
import { main } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V876 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let invoice = { id: '', number: '' }, order = '', delivery = '';
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r) => {
    const plain = item('plain').id, b = await batchId(plain, 'B1');
    const s = await sell(r, plain, ids.store!, b, '800'); invoice = s.invoice; order = s.order.id; delivery = s.delivery.id; await sell(r, plain, ids.store!, b, '1');
  });
});
/** Dates, amounts and document numbers broken over two lines, cut off, or outside the screen, in every table shown. */
const measure = (p: Page) => p.evaluate(() => {
  const WHOLE = /\d{2}-\d{2}-\d{4}|(?:₹\s?)?-?\d[\d,]*\.\d{2}|\b[A-Z]{1,8}[-/][\dA-Z/-]*\d\b/g;
  const broken: string[] = [], outside: string[] = []; let seen = 0;
  for (const cell of document.querySelectorAll<HTMLElement>('#main table td, #main table th')) {
    if (!cell.checkVisibility()) continue;
    const scroll = cell.closest<HTMLElement>('.kit-table-scroll'), swipes = scroll !== null && scroll.scrollWidth > scroll.clientWidth + 1;
    const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) for (const m of (n.textContent ?? '').matchAll(WHOLE)) {
      const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const boxes = [...r.getClientRects()].filter((b) => b.width > 0); if (boxes.length === 0) continue;
      seen += 1; const where = `${m[0]} (${cell.dataset['col'] ?? cell.dataset['label'] ?? cell.tagName})`;
      if (new Set(boxes.map((b) => Math.round(b.top))).size > 1) broken.push(where);
      if (!swipes && boxes.some((b) => b.right > document.documentElement.clientWidth + 1 || b.left < -1)) outside.push(where);
      const c = cell.getBoundingClientRect(); if (boxes.some((b) => b.right > c.right + 1 || b.left < c.left - 1)) outside.push(`${where} out of its cell`);
    }
  }
  return { seen, broken: [...new Set(broken)], outside: [...new Set(outside)], sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    swipes: [...document.querySelectorAll('#main .kit-table-scroll')].map((s) => s.scrollWidth - s.clientWidth).filter((x) => x > 1) };
});
const settled = async (p: Page) => { await expect(main(p).locator('h1').first()).toBeVisible({ timeout: 20_000 }); await expect(p.locator('.kit-skeleton').filter({ visible: true })).toHaveCount(0, { timeout: 20_000 }); await p.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); };
for (const width of [320, 1366]) test(`876 whole at ${width} px: lists, ledgers, records`, async ({ page }) => {
  test.setTimeout(300_000); await page.setViewportSize({ width, height: 800 }); const bad: string[] = [];
  const check = async (name: string, must = true) => {
    const m = await measure(page), axe = (await seriousA11yIssues(page)).map(String); N(`${width} ${name}`, m);
    if (must && m.seen === 0) bad.push(`${name}: nothing measured`);
    if (m.broken.length > 0) bad.push(`${name} broken: ${m.broken.join(' | ')}`); if (m.outside.length > 0) bad.push(`${name} outside: ${m.outside.join(' | ')}`);
    if (m.sideways > 0) bad.push(`${name} sideways ${m.sideways}px`); if (axe.length > 0) bad.push(`${name} axe: ${axe.join(' ')}`);
  };
  const open = async (path: string, must = true) => { await page.goto(path); await settled(page); await check(path.replace(/[0-9a-f-]{36}/, 'ID'), must); };
  for (const p of ['/sales/invoices', '/sales/orders', '/purchases/receipts']) await open(p); await open('/accounts/journal', false);
  for (const p of ['/accounts/reports/day-book', '/accounts/reports/trial-balance', '/accounts/reports/ageing', '/accounts/collect', `/accounts/collect/${ids.buyer}`]) await open(p);
  await page.goto('/accounts/reports/ledger'); await settled(page); const pick = main(page).locator('select[name="accountId"]'); const debtors = await pick.locator('option').filter({ hasText: /receivable|debtor/i }).first().getAttribute('value'); await pick.selectOption(debtors!); await main(page).locator('.kit-form button[type="submit"]').first().click(); await expect(main(page).locator('table').first()).toBeVisible(); await settled(page); await check('one account’s ledger');
  for (const p of [`/sales/invoices/${invoice.id}`, `/sales/orders/${order}`]) await open(p); for (const p of [`/sales/deliveries/${delivery}`, `/admin/parties/${ids.buyer}`, '/dashboard', '/accounts/gst/payments', '/accounts/tds/rates']) await open(p, false);
  // A number held whole is still its document's link.
  await page.goto('/sales/invoices'); await settled(page); await main(page).getByRole('link', { name: invoice.number, exact: true }).filter({ visible: true }).first().click(); await expect.poll(() => new URL(page.url()).pathname).toBe(`/sales/invoices/${invoice.id}`);
  expect(bad).toEqual([]);
});
