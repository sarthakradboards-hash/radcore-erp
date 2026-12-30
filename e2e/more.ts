// A record page keeps its rare and risky actions under "More" (RAD-277).
import { expect, type Page } from '@playwright/test';

// The page's own, not the menu bar's "More".
export const more = (page: Page) => page.getByRole('main').getByRole('button', { name: 'More', exact: true });

/** Chooses one of them. */
export async function inMore(page: Page, name: string) {
  await more(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

/** The page offers none of these, as a button, a link or in the menu. Call it once the page is drawn. */
export async function notOffered(page: Page, ...names: string[]) {
  for (const name of names) await expect(page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true }))).toHaveCount(0);
  if (await more(page).count() === 0) return;
  await more(page).click();
  await expect(page.getByRole('menu')).toBeVisible();
  for (const name of names) await expect(page.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
}
