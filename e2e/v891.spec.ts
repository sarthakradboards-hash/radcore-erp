// Test round only, never merged (RAD-277, #891): half-typed and wrong-way dates in the filters outside kit forms.
import type { Locator, Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
const HALF = 'Type the whole date, or leave the box empty.', BACK = 'The start date is after the end date', N = (what: string, v: unknown) => console.log(`V891 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const said = (p: Page, words: string) => p.locator('#main').getByRole('alert').filter({ hasText: words });
const watch = (p: Page, path: string) => { const asked: string[] = []; p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === path) asked.push(u.searchParams.get('input') ?? ''); }); return asked; };
const good = async (p: Page) => { expect((await seriousA11yIssues(p)).map(String)).toEqual([]); expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); };
/** Nothing lies over it: a press in its middle reaches it. */
const free = (l: Locator) => l.evaluate((e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at === e || e.contains(at); });
for (const [path, api] of [['/sales/invoices', '/api/sales/invoices'], ['/purchases/bills', '/api/purchasing/bills'], ['/sales/quotes', '/api/sales/quotes']] as const) for (const width of [1366, 320]) test(`891 ${path} at ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 }); const asked = watch(page, api); await page.goto(path); await page.waitForLoadState('networkidle').catch(() => undefined); const filters = page.getByRole('button', { name: /^Filters/ }); if (await filters.isVisible()) await filters.click();
  const from = page.getByLabel('From date'), to = page.getByLabel('To date'), show = page.getByRole('search').getByRole('button', { name: 'Show' }), clear = page.getByRole('search').getByRole('button', { name: 'Clear', exact: true });
  // A range that holds, first: a refusal must leave it on.
  await from.fill('2026-12-01'); await to.fill('2026-12-31'); await show.click(); await expect.poll(() => asked.at(-1) ?? '').toContain('2026-12-01'); await page.waitForTimeout(700); const n = asked.length;
  for (const enter of [false, true]) {
    await to.evaluate((e: HTMLInputElement) => { e.value = ''; }); await to.focus(); await to.pressSequentially('12/'); if (enter) await page.keyboard.press('Enter'); else await show.click();
    await expect(said(page, HALF)).toBeVisible(); await expect(to).toHaveAttribute('aria-invalid', 'true'); await expect(to).toBeFocused(); expect(await to.getAttribute('aria-describedby')).toBe(await said(page, HALF).getAttribute('id')); await expect(from).not.toHaveAttribute('aria-invalid', 'true'); expect(await free(clear)).toBe(true); expect(asked.length).toBe(n); await good(page);
    // Finishing the date takes the words away, and the list then follows it.
    await to.fill('2026-12-30'); await expect(said(page, HALF)).toHaveCount(0);
  }
  await to.fill('2026-11-01'); await to.press('Enter'); await expect(said(page, BACK)).toBeVisible(); await expect(to).toHaveAttribute('aria-invalid', 'true'); expect(await free(clear)).toBe(true); expect(asked.length).toBe(n); await good(page);
  await to.fill('2026-12-29'); await show.click(); await expect(said(page, BACK)).toHaveCount(0); await expect.poll(() => asked.at(-1) ?? '').toContain('2026-12-29');
  await from.evaluate((e: HTMLInputElement) => { e.value = ''; }); await from.focus(); await from.pressSequentially('12/'); await show.click(); await expect(said(page, HALF)).toBeVisible(); await clear.focus(); await page.keyboard.press('Enter'); await expect(said(page, HALF)).toHaveCount(0); expect(await from.evaluate((e: HTMLInputElement) => e.validity.badInput)).toBe(false); await expect(to).toHaveValue(''); await expect(page.getByRole('searchbox').first()).toBeFocused(); await expect.poll(() => (asked.at(-1) ?? '').includes('2026-12')).toBe(false); await expect(clear).toHaveCount(0);
  N(`${path} ${width} reads`, asked.length);
});
for (const width of [1366, 320]) test(`891 job register at ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 }); const asked = watch(page, '/api/jobs/register'); await page.goto('/workshop/register'); await expect(page.getByRole('table', { name: 'Job register' })).toBeVisible(); await page.waitForLoadState('networkidle').catch(() => undefined); const from = page.getByLabel('In from'), to = page.locator('#main input[type="date"]').nth(1);
  await from.fill('2026-12-01'); await to.fill('2026-12-31'); await to.blur(); await expect.poll(() => asked.at(-1) ?? '').toContain('2026-12-31'); await page.waitForTimeout(700); const n = asked.length;
  await to.fill('2026-11-01'); await to.blur(); await page.waitForTimeout(500); N(`register ${width} wrong way`, await page.locator('#main').getByRole('alert').allInnerTexts()); await expect(page.locator('#main').getByRole('alert').first()).toBeVisible(); expect(asked.length).toBe(n); await good(page);
  await to.fill('2026-12-30'); await to.blur(); await expect(page.locator('#main').getByRole('alert')).toHaveCount(0); await expect.poll(() => asked.at(-1) ?? '').toContain('2026-12-30'); await page.waitForTimeout(700); const m = asked.length;
  await page.reload(); await expect(page.getByRole('table', { name: 'Job register' })).toBeVisible(); await page.waitForLoadState('networkidle').catch(() => undefined); const k = asked.length; await to.focus(); await to.pressSequentially('12/'); await page.keyboard.press('Shift+Tab'); await from.focus(); await expect(said(page, HALF)).toBeVisible(); await expect(to).toHaveAttribute('aria-invalid', 'true'); expect(asked.length).toBe(k); await good(page);
  await to.fill('2026-12-28'); await to.blur(); await expect(said(page, HALF)).toHaveCount(0); await expect.poll(() => asked.at(-1) ?? '').toContain('2026-12-28'); N(`register ${width} reads`, [m, asked.length]);
});
// The join with #874: "Clear filters" on an empty list empties a half-typed date too, refused or not yet.
for (const width of [1366, 320]) for (const refused of [false, true]) test(`891 Clear filters on an empty list at ${width} px, ${refused ? 'after a refusal' : 'half-typed only'}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 }); const asked = watch(page, '/api/sales/orders'); await page.goto('/sales/orders'); await page.waitForLoadState('networkidle').catch(() => undefined); const filters = page.getByRole('button', { name: /^Filters/ }); if (await filters.isVisible()) await filters.click();
  const bar = page.getByRole('search'), box = bar.getByRole('searchbox'), from = page.getByLabel('From date'), to = page.getByLabel('To date'), show = bar.getByRole('button', { name: 'Show' }), all = page.locator('#main').getByRole('button', { name: 'Clear filters' });
  await box.fill('zz-no-such-order'); await show.click(); await expect(all).toBeVisible({ timeout: 20_000 });
  const half = (e: HTMLInputElement) => e.validity.badInput;
  for (const date of [from, to]) { await date.focus(); await date.pressSequentially('12/'); await date.blur(); expect(await date.evaluate(half), 'half-typed to begin with').toBe(true); }
  if (refused) { await show.click(); await expect(said(page, HALF)).toBeVisible(); await expect(all).toBeVisible(); await good(page); }
  expect(await free(all)).toBe(true); await all.focus(); await page.keyboard.press('Enter');
  for (const date of [from, to]) { expect(await date.evaluate(half)).toBe(false); await expect(date).toHaveValue(''); await expect(date).not.toHaveAttribute('aria-invalid', 'true'); }
  await expect(said(page, HALF)).toHaveCount(0); await expect(all).toHaveCount(0); await expect(box).toHaveValue(''); await expect(box).toBeFocused(); await expect.poll(() => (asked.at(-1) ?? '').includes('zz-no-such')).toBe(false); N(`Clear filters ${width} ${refused}`, asked.length);
  await show.click(); await expect(said(page, HALF)).toHaveCount(0); await good(page);
});
