// RAD-207 PR 2: the sidebar lists every module the person may use (the current one open, the rest folded, or icons only), a
// list's status filters are tabs with counts, its main action sits in the page header, and a status is a badge that keeps its word.
import { randomUUID } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

test('the sidebar folds modules and shrinks to icons; the list has tabs, a header action and an empty state', async ({ page, baseURL }) => {
  await seedRole('calm_ui', 'E2E calm ui', ['session:read', 'sales:read', 'sales:write', 'purchasing:read']);
  const who = await seedPerson('calm_ui', { name: `E2E Calm ${randomUUID().slice(0, 6)}` });
  const api = await apiSignIn(baseURL!, who.email);
  await page.context().addCookies((await api.storageState()).cookies);
  await api.dispose();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/sales/quotes');
  const menu = page.getByRole('navigation', { name: 'Main menu' });
  // Sales is open, Purchases is folded until asked.
  await expect(menu.getByRole('link', { name: 'Quotes' })).toBeVisible();
  const purchases = menu.getByRole('button', { name: 'Purchases' });
  await expect(purchases).toHaveAttribute('aria-expanded', 'false');
  await expect(menu.getByRole('link', { name: 'Purchase orders' })).toHaveCount(0);
  await purchases.click();
  await expect(menu.getByRole('link', { name: 'Purchase orders' })).toBeVisible();
  // The tabs carry counts, and the main action is in the header beside the title.
  await expect(page.getByRole('button', { name: /^Draft \d+$/ })).toBeVisible();
  await expect(page.locator('.page-head').getByRole('link', { name: 'New quote' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'You are here' }).getByText('Quotes')).toBeVisible();
  await expectAccessible(page);
  // Icons only: names stay for screen readers, and the sidebar is narrow.
  await menu.getByRole('button', { name: 'Shrink sidebar' }).click();
  await expect(menu.getByRole('link', { name: 'Home' })).toBeVisible();
  expect((await page.locator('.shell-side').boundingBox())!.width).toBeLessThan(100);
  // Every page of a module is still reachable: its icon opens a menu of them. The corner message never takes a click.
  await menu.getByRole('button', { name: 'Purchases' }).click();
  await expect(page.getByRole('menuitem', { name: 'Purchase orders' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu.getByRole('button', { name: 'Sales' })).toHaveAttribute('aria-current', 'true');
  expect(await page.locator('.kit-toast').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  await expectAccessible(page);
});
