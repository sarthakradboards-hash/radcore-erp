// Test round only, never merged (RAD-277, #1003): the lead board's quick add and Move button, and GST rates by address. Made-up data.
import { randomInt, randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ mode: 'default', timeout: 180_000 });
const N = (what: string, v: unknown) => console.log(`VB ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const u = randomUUID().slice(0, 6).toUpperCase(), phone = () => `9${String(randomInt(100_000_000, 999_999_999))}`;
const WIDTHS = [1920, 1366, 1024, 768, 390, 320];
const col = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const quick = (page: Page) => page.getByRole('form', { name: 'Quick add a lead' });
const at = async (l: Locator) => (await l.boundingBox())!;
const noSideways = async (page: Page, what: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what}: sideways`).toBeLessThanOrEqual(0);
const themed = async (page: Page, to: 'light' | 'dark') => { await page.evaluate((v) => { localStorage.setItem('radcore-theme', v); }, to); await page.reload(); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); if (to === 'dark') await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark'); };

test('b1 quick add: one box under the other, as wide as the column, at every width; refused and saved from the keyboard', async ({ page }) => {
  await page.goto('/crm/board');
  for (const theme of ['light', 'dark'] as const) {
    await themed(page, theme); await page.setViewportSize({ width: 1366, height: 900 }); await page.getByRole('button', { name: 'Quick add a lead', exact: true }).click(); await expect(quick(page).getByLabel('Phone')).toBeFocused();
    for (const refused of [false, true]) {
      if (refused) { await quick(page).getByRole('button', { name: 'Add the lead' }).click(); await expect(quick(page).getByLabel('Phone')).toHaveAttribute('aria-invalid', 'true'); }
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 }); const [c, f, p, n, x, s] = await Promise.all([col(page, 'New'), quick(page), quick(page).getByLabel('Phone'), quick(page).getByLabel('Name'), quick(page).getByRole('button', { name: 'Cancel' }), quick(page).getByRole('button', { name: 'Add the lead' })].map(at));
        N(`quick add ${theme} ${width}${refused ? ' refused' : ''}`, { column: Math.round(c!.width), form: Math.round(f!.width), phone: Math.round(p!.width), name: Math.round(n!.width) });
        expect(n!.y, `${width}: Name under Phone`).toBeGreaterThanOrEqual(p!.y + p!.height); expect(Math.abs(p!.x - n!.x)).toBeLessThanOrEqual(1); expect(Math.abs(p!.width - n!.width)).toBeLessThanOrEqual(1);
        expect(p!.width, `${width}: the column's width`).toBeGreaterThanOrEqual(c!.width - 64);
        for (const b of [f!, p!, n!, x!, s!]) { expect(b.x, `${width}: inside the column`).toBeGreaterThanOrEqual(c!.x); expect(b.x + b.width, `${width}: inside the column`).toBeLessThanOrEqual(c!.x + c!.width + 0.5); }
        expect(Math.min(x!.y, s!.y), `${width}: buttons under the boxes`).toBeGreaterThanOrEqual(n!.y + n!.height); expect(x!.x + x!.width <= s!.x + 0.5 || s!.x + s!.width <= x!.x + 0.5 || x!.y + x!.height <= s!.y + 0.5 || s!.y + s!.height <= x!.y + 0.5, `${width}: buttons apart`).toBe(true);
        await noSideways(page, `${width}`); if (width === 1366 || width === 320) await expectAccessible(page);
      }
    }
  }
  await themed(page, 'light'); await page.setViewportSize({ width: 390, height: 800 });
  const open = page.getByRole('button', { name: 'Quick add a lead', exact: true }), name = `Board typed ${u}`;
  await open.focus(); await page.keyboard.press('Enter'); await expect(quick(page).getByLabel('Phone')).toBeFocused(); await page.keyboard.type('12345'); await page.keyboard.press('Enter'); await expect(quick(page).getByLabel('Phone')).toHaveAttribute('aria-invalid', 'true');
  await quick(page).getByLabel('Phone').fill(phone()); await quick(page).getByLabel('Phone').focus(); await page.keyboard.press('Tab'); await expect(quick(page).getByLabel('Name')).toBeFocused(); await page.keyboard.type(name); await page.keyboard.press('Enter');
  await expect(quick(page)).toHaveCount(0); await expect(col(page, 'New').getByRole('link', { name, exact: true })).toBeVisible(); await expect(open).toBeFocused();
});

test('b2 a card’s button reads "Move to…", names its lead for speech, and still moves it, keyboard and mouse, a long name too', async ({ page, baseURL }) => {
  const short = `Asha ${u}`, long = `Shri Venkatanarasimharajuvaripeta Lakshminarayanan and Sons Electric Scooters ${u}`;
  for (const name of [short, long]) { const res = await page.request.post('/api/leads', { data: { phone: phone(), name, source: 'manual' }, headers: { origin: new URL(baseURL!).origin, 'idempotency-key': randomUUID() } }); expect(res.status(), await res.text()).toBe(200); }
  await page.goto('/crm/board'); const btn = (name: string, where = 'New') => col(page, where).getByRole('button', { name: `Move to… ${name}`, exact: true });
  for (const theme of ['light', 'dark'] as const) {
    await themed(page, theme);
    for (const name of [short, long]) for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 }); await expect(btn(name)).toBeVisible();
      const look = await btn(name).evaluate((b) => { const hidden = [...b.querySelectorAll('.visually-hidden')], seen = b.cloneNode(true) as HTMLElement; seen.querySelectorAll('.visually-hidden, svg').forEach((e) => e.remove()); return { seen: seen.textContent!.replace(/\s+/g, ' ').trim(), hidden: hidden.map((h) => h.getBoundingClientRect().width), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) }; });
      if (theme === 'light') N(`move ${name === long ? 'long' : 'short'} ${width}`, look); expect(look.seen.replace(/[▾▼⌄]/g, '').trim()).toBe('Move to…'); expect(Math.max(...look.hidden)).toBeLessThanOrEqual(1); expect(look.h, 'one line').toBeLessThan(60);
      const c = await at(col(page, 'New')), b = await at(btn(name)); expect(b.x + b.width).toBeLessThanOrEqual(c.x + c.width + 0.5); await noSideways(page, `${width}`);
    }
    for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 900 }); await btn(long).click(); await expect(page.getByRole('menuitem', { name: 'Move to Contacted' })).toBeVisible(); await noSideways(page, `menu ${width}`); await expectAccessible(page); await page.keyboard.press('Escape'); await expect(btn(long)).toBeFocused(); }
  }
  await themed(page, 'light'); await page.setViewportSize({ width: 1366, height: 900 });
  await btn(short).focus(); await page.keyboard.press('Enter'); await page.getByRole('menuitem', { name: 'Move to Contacted' }).press('Enter'); await expect(btn(short, 'Contacted')).toBeVisible(); await expect(btn(short)).toHaveCount(0); await expect(col(page, 'Contacted').getByRole('link', { name: short, exact: true })).toBeFocused();
  await btn(long).click(); await page.getByRole('menuitem', { name: 'Move to Interested' }).click(); await expect(btn(long, 'Interested')).toBeVisible();
});

test.describe('b3', () => {
  test.use({ storageState: stateFor('sales') });
  test('b3 GST rates by address as Sales: one card, a way home, nothing asked of the server and refused', async ({ page }) => {
    await page.goto('/admin/gst-rates'); const m = page.locator('#main');
    for (const theme of ['light', 'dark'] as const) {
      await themed(page, theme); await expect(m.getByRole('heading')).toHaveText(['You can’t open this']); await expect(m.getByText('Seeing GST rates needs a permission your role doesn’t have. Ask an admin if you need it.', { exact: true })).toHaveCount(1);
      await expect(m.locator('.page-state')).toHaveCount(1); await expect(m.getByRole('alert')).toHaveCount(0); await expect(m.locator('form, table')).toHaveCount(0); await expect(m.getByRole('button')).toHaveCount(0);
      for (const width of WIDTHS) { await page.setViewportSize({ width, height: 800 }); await noSideways(page, `${width}`); if (width === 1366 || width === 320) await expectAccessible(page); }
    }
    N('links on the card page', await m.getByRole('link').allInnerTexts()); await m.getByRole('link', { name: 'Go to the home page' }).click(); await expect(page).toHaveURL(/\/$/);
  });
});
test.describe('b4', () => {
  test.use({ storageState: stateFor('accounts') });
  test('b4 GST rates as Accounts is as before', async ({ page }) => {
    await page.goto('/admin/gst-rates'); const m = page.locator('#main'); await expect(page.getByRole('heading', { level: 1 })).toHaveText('GST rates'); await expect(m.getByText('You can’t open this')).toHaveCount(0);
    await expect(m.getByRole('table').first()).toBeVisible(); await page.getByLabel('Show HSN codes starting with').fill('95'); await page.getByRole('button', { name: 'Show', exact: true }).click(); await page.waitForLoadState('networkidle'); await expect(m.getByRole('alert')).toHaveCount(0);
    N('accounts sees', { buttons: await m.getByRole('button').allInnerTexts(), tables: await m.getByRole('table').count() }); await expectAccessible(page);
  });
});
test.describe('b5', () => {
  test.use({ storageState: stateFor('sales'), expectedStatuses: [403] });
  test('b5 only written down: what the neighbour page, reverse-charge rules, says to Sales', async ({ page }) => {
    await page.goto('/admin/rcm-rules'); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible(); await page.waitForLoadState('networkidle'); N('rcm-rules for Sales', (await page.locator('#main').innerText()).slice(0, 500));
  });
});
