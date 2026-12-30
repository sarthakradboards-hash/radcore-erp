// RAD-50, RAD-220: the top bar's menus as a signed-in person sees them inside an app: the app grid button, the app's name,
// then its pages and dropdowns they may open. At a narrow width the pages are one Menu button (the list is display: none, so it
// isn't in the accessibility tree). Either way the page they are on is marked. The role seeded here holds session:read (the
// shell needs it) and journal:read, so in Accounts its person sees Journal and, under Configuration, Chart of accounts.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, type Person } from './people.ts';

const ROLE = 'menu_journal_reader';
let person: Person;

test.beforeAll(async () => {
  await seedRole(ROLE, 'E2E menu, journal reader', ['session:read', 'journal:read']);
  person = await seedPerson(ROLE, { name: `E2E Menu ${randomUUID().slice(0, 6)}` });
});

const menu = (page: Page) => page.getByRole('navigation', { name: 'Main menu' });
async function open(page: Page, baseURL: string, width: number) {
  const api = await apiSignIn(baseURL, person.email);
  await page.context().addCookies((await api.storageState()).cookies);
  await api.dispose();
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/accounts/journal');
  await page.waitForFunction(() => Object.keys(document.querySelector('main') ?? {}).some((k) => k.startsWith('__reactFiber')));
}

test('at 320 px the bar holds the app grid and one Menu button listing the pages this person may open, the current one marked', async ({ page, baseURL }) => {
  await open(page, baseURL!, 320);
  await expect(menu(page).getByRole('link')).toHaveText(['Home']);
  await menu(page).getByRole('button', { name: 'Menu' }).click();
  const items = page.getByRole('menuitem');
  await expect(items).toHaveText(['Journal', 'Chart of accounts']);
  await expect(items.filter({ hasText: 'Journal' })).toHaveAttribute('aria-current', 'page');
  // No sideways scroll: every entry is reached from the button, none from a scroller.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('at 1280 px the menus sit beside the app name, and there is no Menu button', async ({ page, baseURL }) => {
  await open(page, baseURL!, 1280);
  await expect(menu(page).getByRole('button', { name: 'Menu' })).toHaveCount(0);
  await expect(menu(page).getByRole('link')).toHaveText(['Home', 'Journal']);
  await expect(menu(page)).toContainText('Accounts');
  await expect(menu(page).getByRole('link', { name: 'Journal' })).toHaveAttribute('aria-current', 'page');
  await menu(page).getByRole('button', { name: 'Configuration' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Chart of accounts']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem')).toHaveCount(0);
  await expect(menu(page).getByRole('button', { name: 'Configuration' })).toBeFocused();
});

test('at 1366 px the menus of the accounts app stand on one row', async ({ page, baseURL }) => {
  await open(page, baseURL!, 1366);
  const rows = await page.locator('.shell-app-menus > li').evaluateAll((all) => new Set(all.map((li) => (li as HTMLElement).offsetTop)).size);
  expect(rows).toBe(1);
});

test('at 320 px a two-digit bell count leaves every top-bar button a big enough target (RAD-208)', async ({ page, baseURL }) => {
  await page.route('**/api/me/notifications/unread*', (r) => r.fulfill({ json: { unread: 12 } }));
  await open(page, baseURL!, 320);
  await expect(page.locator('.bell-count')).toHaveText('12');
  const edges = await page.locator('.shell-header button:visible').evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).map((r) => [r.left, r.right] as const));
  edges.slice(1).forEach(([left], i) => expect(left - edges[i]![1]).toBeGreaterThanOrEqual(8));
  expect(edges.at(-1)![1]).toBeLessThanOrEqual(320);
  await expectAccessible(page);
});
