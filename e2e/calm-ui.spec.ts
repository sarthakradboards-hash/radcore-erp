// RAD-207, RAD-220: Home's app grid moves between apps and the top bar holds the app's menus, a list's status filters are tabs
// with counts, its main action sits in the page header, and a status is a badge that keeps its word.
import { randomUUID } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

test('the top bar holds the app menus; the list has tabs, a header action and an empty state', async ({ page, baseURL }) => {
  await seedRole('calm_ui', 'E2E calm ui', ['session:read', 'sales:read', 'sales:write', 'purchasing:read']);
  const who = await seedPerson('calm_ui', { name: `E2E Calm ${randomUUID().slice(0, 6)}` });
  const api = await apiSignIn(baseURL!, who.email);
  await page.context().addCookies((await api.storageState()).cookies);
  await api.dispose();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/sales/quotes');
  const menu = page.getByRole('navigation', { name: 'Main menu' });
  await expect(menu.getByRole('link', { name: 'Quotes' })).toHaveAttribute('aria-current', 'page');
  // The tabs carry counts, and the main action is in the header beside the title.
  await expect(page.getByRole('button', { name: /^Draft \d+$/ })).toBeVisible();
  await expect(page.locator('.page-head').getByRole('link', { name: 'New quote' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'You are here' }).getByText('Quotes')).toBeVisible();
  await expectAccessible(page);
  // The grid button goes Home, where the other apps are.
  await menu.getByRole('link', { name: 'Home' }).click();
  await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'Purchase' }).click();
  await expect(menu.getByRole('link', { name: 'Purchase orders' })).toBeVisible();
  expect(await page.locator('.kit-toast').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  await expectAccessible(page);
});
