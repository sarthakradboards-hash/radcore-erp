// RAD-50 / #261 (auditor-3's SHOULD), RAD-176: the sidebar as a signed-in person sees it inside a module: Home, then the
// module's pages they may open. At phone width it is one Menu button (the list is display: none, so it isn't in the
// accessibility tree); wider, it is the list and no button. Either way the page they are on is marked. The role seeded
// here holds session:read (the shell needs it) and journal:read, so in Accounts its person sees Journal and Chart of
// accounts, and nothing from another module.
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

test('at 320 px the menu is one Menu button listing Home and the pages this person may open, the current one marked', async ({ page, baseURL }) => {
  await open(page, baseURL!, 320);
  await expect(menu(page).getByRole('link')).toHaveCount(0);
  await menu(page).getByRole('button', { name: 'Menu' }).click();
  const items = page.getByRole('menuitem');
  await expect(items).toHaveText(['Home', 'Journal', 'Chart of accounts']);
  await expect(items.filter({ hasText: 'Journal' })).toHaveAttribute('aria-current', 'page');
  await expect(items.filter({ hasText: 'Home' })).not.toHaveAttribute('aria-current', 'page');
  // No sideways scroll: every entry is reached from the button, none from a scroller.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('at 1280 px the menu is the list of links under the module name, and there is no Menu button', async ({ page, baseURL }) => {
  await open(page, baseURL!, 1280);
  await expect(menu(page).getByRole('button', { name: 'Menu' })).toHaveCount(0);
  await expect(menu(page).getByRole('link')).toHaveText(['Home', 'Journal', 'Chart of accounts']);
  await expect(menu(page)).toContainText('Accounts');
  await expect(menu(page).getByRole('link', { name: 'Journal' })).toHaveAttribute('aria-current', 'page');
});

test('at 320 px a two-digit bell count leaves every top-bar button a big enough target (RAD-208)', async ({ page, baseURL }) => {
  await page.route('**/api/me/notifications/unread*', (r) => r.fulfill({ json: { unread: 12 } }));
  await open(page, baseURL!, 320);
  await expect(page.locator('.bell-count')).toHaveText('12');
  await expectAccessible(page);
});
