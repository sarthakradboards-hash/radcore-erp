// Test round only, never merged (RAD-277, #929): a half-typed date and time is called unfinished, on a stock count and a test ride. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { main, sql } from './o3.ts';
import { ids, item, seed } from './o250.ts';
import { stateFor } from './people.ts';

// The box is in the browser's own time, and the shops are in India.
test.use({ storageState: stateFor('admin'), actionTimeout: 20_000, timezoneId: 'Asia/Kolkata' });
const N = (what: string, v: unknown) => console.log(`V929 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const HALF = /Type the whole date and time/;
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const bad = (p: Page, label: string) => p.getByLabel(label, { exact: true }).evaluate((b: HTMLInputElement) => b.validity.badInput);
const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const saved = async (reason: string) => Number((await sql('select count(*)::int as n from radcore.stock_counts where reason = $1', [reason]))[0]!['n']);
const pick = async (p: Page, label: RegExp, text: string) => { const c = main(p).getByRole('combobox', { name: label }).first(); await c.click(); await c.fill(text); await p.getByRole('option').filter({ hasText: text }).first().click(); };
for (const width of [1366, 320]) for (const enter of [false, true]) test(`929-1 stock count at ${width} px, ${enter ? 'Enter' : 'the button'}: half-typed is refused in words, then saved once`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 }); let posts = 0; page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/stock/counts') posts += 1; });
  await page.goto('/stock/counts/new'); const box = page.getByLabel('Counted at', { exact: true }); await expect(box).not.toHaveValue(''); const reason = `V929 ${width} ${enter} ${Date.now()}`;
  await pick(page, /^Place$/, String((await sql('select name from radcore.locations where id = $1', [ids.store]))[0]!['name'])); await main(page).getByLabel('Reason').fill(reason); await pick(page, /^Item/, item('plain').name); await main(page).getByLabel('Batch', { exact: true }).first().selectOption({ label: 'B1' }); await main(page).getByLabel('Found', { exact: true }).first().fill('1');
  await box.fill(''); await box.pressSequentially('12'); const save = main(page).getByRole('button', { name: 'Save the count' });
  if (enter) await box.press('Enter'); else await save.click();
  await expect(box).toHaveAccessibleDescription(HALF); await expect(box).toHaveAttribute('aria-invalid', 'true'); expect(await bad(page, 'Counted at')).toBe(true); await expect(box).toBeFocused(); expect(posts).toBe(0); await expect(page).toHaveURL(/\/stock\/counts\/new$/);
  N(`count ${width} ${enter}`, await box.evaluate((b) => (b.getAttribute('aria-describedby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent))); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
  // Emptied, it is missing, not unfinished; whole, it saves once.
  // Whole first: emptying a half-typed box from a script leaves its parts in WebKit.
  await box.fill('2026-12-30T10:00'); await box.fill(''); expect(await bad(page, 'Counted at')).toBe(false); await save.click(); await expect(box).not.toHaveAccessibleDescription(HALF); await expect(box).toHaveAttribute('aria-invalid', 'true'); N(`count ${width} emptied`, await box.evaluate((b) => (b.getAttribute('aria-describedby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent))); expect(posts).toBe(0);
  const now = new Date(Date.now() - 60_000 + 330 * 60_000).toISOString().slice(0, 16); await box.fill(now); await expect(box).not.toHaveAttribute('aria-invalid', 'true');
  if (enter) await box.press('Enter'); else await save.click(); await expect.poll(() => new URL(page.url()).pathname, { timeout: 20_000 }).toMatch(/^\/stock\/counts\/[0-9a-f-]{36}$/); expect(posts).toBe(1); expect(await saved(reason)).toBe(1);
});
for (const width of [1366, 320]) for (const enter of [false, true]) test(`929-2 test ride at ${width} px, ${enter ? 'Enter' : 'the button'}: half-typed is refused in words`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 }); let posts = 0; page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/sales/test-rides') posts += 1; });
  await page.goto('/sales/test-rides/new'); const box = page.getByLabel('When', { exact: true }); await expect(box).toBeEnabled(); await box.pressSequentially('12');
  if (enter) await box.press('Enter'); else await main(page).getByRole('button', { name: 'Schedule the ride' }).click();
  await expect(box).toHaveAccessibleDescription(HALF); expect(posts).toBe(0); N(`ride ${width} ${enter}`, await box.evaluate((b) => (b.getAttribute('aria-describedby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent))); expect(await sideways(page)).toBeLessThanOrEqual(0); await expectAccessible(page);
  await box.fill('2026-12-31T10:30'); await expect(box).not.toHaveAccessibleDescription(HALF);
});
