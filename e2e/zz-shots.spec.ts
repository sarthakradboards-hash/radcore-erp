// Scratch, never merged: pictures of #907's screens, taken on GitHub after the journeys have made their records.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });
test.setTimeout(600_000);

const out = (name: string) => new URL(`../shots/${name}.png`, import.meta.url).pathname;
const SIZES = [['1366', 1366, 900, 'light'], ['320', 320, 700, 'light'], ['320-dark', 320, 700, 'dark']] as const;

/** Each dialog: where, and the presses that open it. */
const DIALOGS: [string, (page: Page) => Promise<unknown>][] = [
  ['lead-reply', async (p) => {
    await p.goto('/crm/leads');
    await p.locator('main a[href^="/crm/leads/"]:not([href$="/new"])').first().click();
    await p.getByRole('button', { name: 'Quick reply', exact: true }).click();
    await p.getByRole('dialog').getByLabel('Reply').selectOption({ index: 1 });
    await p.getByRole('button', { name: 'Show the text' }).click();
    await expect(p.getByRole('region', { name: 'The text' })).toBeVisible();
  }],
  ['gst-payment-cancel', async (p) => {
    await p.goto('/accounts/gst/payments');
    await p.getByRole('button', { name: /^Cancel payment/ }).first().click();
  }],
  ['send-invoice', async (p) => {
    await p.goto('/sales/invoices');
    await p.locator('main td a[href^="/sales/invoices/"]').filter({ hasText: /\d/ }).first().click();
    await p.getByRole('button', { name: 'Send', exact: true }).click();
  }],
  ['stock-cancel', async (p) => {
    await p.goto('/stock/transfers');
    await p.locator('main td a[href^="/stock/transfers/"]').first().click();
    await p.getByRole('button', { name: 'Cancel it', exact: true }).click();
  }],
  ['question-session', async (p) => {
    await p.goto('/admin/sessions');
    await p.locator('main td button').first().click();
  }],
];

test('dialogs and statutory dates', async ({ page }) => {
  const missed: string[] = [];
  for (const [label, width, height, colorScheme] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    for (const [name, open] of DIALOGS) {
      try {
        await open(page);
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.waitForTimeout(500);
        await page.screenshot({ path: out(`${name}-${label}`) });
      } catch (e) {
        missed.push(`${name}-${label}: ${String(e).slice(0, 300)}`);
        await page.screenshot({ path: out(`missed-${name}-${label}`) });
      }
    }
    await page.goto('/hr/statutory');
    await expect(page.getByRole('table').first()).toBeVisible();
    await page.screenshot({ path: out(`hr-statutory-${label}`), fullPage: true });
  }
  expect(missed).toEqual([]);
});

test('ledger, day book and statement at 320 in WebKit, numbers on one line', async ({ playwright, baseURL }) => {
  const browser = await playwright.webkit.launch();
  const context = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL!, viewport: { width: 320, height: 700 } });
  const page = await context.newPage();
  const found: Record<string, unknown> = {};
  const measure = async (name: string) => {
    await expect(page.locator('.kit-table td .kit-date').first()).toBeVisible();
    await page.screenshot({ path: out(`webkit-${name}-320`), fullPage: true });
    found[name] = await page.evaluate(() => Array.from(document.querySelectorAll('.kit-table td .kit-date'),
      (d) => (d.getClientRects().length > 1 ? d.textContent : null)).filter(Boolean));
  };
  const from = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
  const to = new Date().toISOString().slice(0, 10);
  await page.goto(`/accounts/reports/day-book?from=${from}&to=${to}`);
  await measure('day-book');
  await page.goto('/accounts/reports/ledger');
  const account = page.getByLabel('Account');
  // The first account with anything posted to it.
  for (let i = 1; i < 60; i++) {
    await account.selectOption({ index: i });
    const value = await account.inputValue();
    await page.goto(`/accounts/reports/ledger?accountId=${value}&from=${from}&to=${to}`);
    await expect(page.getByRole('table')).toBeVisible();
    await page.waitForLoadState('networkidle');
    if (await page.locator('.kit-table td a').count() > 0) break;
  }
  await measure('ledger');
  await page.goto('/accounts/collect');
  await page.locator('main td a[href^="/accounts/collect/"]').first().click();
  await measure('statement');
  await browser.close();
  expect(found).toEqual({ 'day-book': [], ledger: [], statement: [] });
});
