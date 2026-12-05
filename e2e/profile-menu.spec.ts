// RAD-207, in a real browser: Home is Light until the person chooses otherwise, the profile menu (the avatar in the top bar)
// holds who they are, the theme choice, their own pages and Sign out, and the choice survives a reload with no flash.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, type Person } from './people.ts';

test.describe.configure({ mode: 'serial' });

const R = randomUUID().slice(0, 6).toUpperCase();
const ROLE = 'profile_demo';
let who: Person;

const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset['theme']);
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const avatar = (page: Page) => page.getByRole('button', { name: /^Account menu for / });

test.beforeAll(async () => {
  await seedRole(ROLE, `E2E profile role ${R}`, ['session:read']);
  who = await seedPerson(ROLE, { name: `E2E Profile ${R}` });
});

test.beforeEach(async ({ page, baseURL }) => {
  const a = await apiSignIn(baseURL!, who.email);
  await page.context().addCookies((await a.storageState()).cookies);
  await a.dispose();
});

test('Light by default; the menu names the person and role, and Escape returns focus to the avatar', async ({ page }) => {
  await page.goto('/');
  expect(await theme(page)).toBe('light');
  await avatar(page).click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText(who.name);
  await expect(menu).toContainText(`E2E profile role ${R}`);
  await expect(menu.getByRole('menuitemradio', { name: 'Light' })).toBeChecked();
  await expect(menu.getByRole('menuitem', { name: 'Change password' })).toHaveAttribute('href', '/account/password');
  await expectAccessible(page);
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem').or(menu.getByRole('menuitemradio')).first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(avatar(page)).toBeFocused();
});

test('Dark is kept across a reload and shown before the page paints; System follows the device', async ({ page }) => {
  await page.goto('/');
  const lightBg = await background(page);
  await avatar(page).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  expect(await theme(page)).toBe('dark');
  await page.reload({ waitUntil: 'commit' });
  // Read as early as the document exists: the inline script has already run.
  await page.waitForFunction(() => document.documentElement.dataset['theme'] !== undefined);
  expect(await theme(page)).toBe('dark');
  await expect.poll(() => background(page)).not.toBe(lightBg);
  await avatar(page).click();
  await page.getByRole('menuitemradio', { name: 'System' }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await theme(page)).toBe('system');
  await expect.poll(() => background(page)).toBe(lightBg);
  await avatar(page).click();
  await page.getByRole('menuitemradio', { name: 'Light' }).click();
});

test('Sign out is in the menu, and the top bar has no other', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await avatar(page).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/);
});
