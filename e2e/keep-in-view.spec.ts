// The box with the cursor and the bar at the foot (RAD-277): the supplier's bill form is enough to show the rule, which the
// quick bill and New invoice share.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), viewport: { width: 390, height: 844 } });

const box = (page: Page) => page.getByLabel('Supplier’s invoice number');

/** Adds `px` of height before the form, or after it, and waits for the page to be drawn again. */
const grow = (page: Page, px: number, where: 'prepend' | 'append') => page.evaluate(([h, side]) => {
  const more = document.createElement('div');
  more.style.blockSize = `${h}px`;
  document.querySelector('#main form')![side](more);
  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
}, [px, where] as const);

/** How far the box reaches over the bar: nothing to worry about when 0 or less. */
const over = (page: Page) => box(page).evaluate((n) => n.getBoundingClientRect().bottom - document.querySelector('.kit-save-bar')!.getBoundingClientRect().top);

test('a box on screen stays clear of the bar as the page grows, and someone who scrolled away stays there', async ({ page }) => {
  await page.goto('/purchases/bills/new');
  // The boxes are off until the page's script is ready, and a box that is off takes no cursor.
  await expect(box(page)).toBeEnabled();
  await box(page).focus();
  await grow(page, 700, 'prepend');
  await expect(box(page)).toBeInViewport();
  expect(await over(page)).toBeLessThanOrEqual(1);
  await grow(page, 2000, 'append');
  await page.mouse.move(195, 300);
  await page.mouse.wheel(0, 1500);
  await expect(box(page)).not.toBeInViewport();
  const at = await page.evaluate(() => scrollY);
  await grow(page, 300, 'append');
  expect(await page.evaluate(() => scrollY)).toBe(at);
});

test('the skip link leaves the page at its top', async ({ page }) => {
  await page.goto('/purchases/bills/new');
  await expect(box(page)).toBeEnabled();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to the main content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
  await grow(page, 300, 'append');
  expect(await page.evaluate(() => scrollY)).toBeLessThan(200);
});

// This file runs in Chromium only, so the test opens Firefox itself: it left a box reached by keyboard partly behind the bar.
test('in Firefox a box that gets the cursor behind the bar is brought above it', async ({ playwright, baseURL }) => {
  const firefox = await playwright.firefox.launch();
  const page = await (await firefox.newContext({ storageState: stateFor('admin'), baseURL: baseURL!, viewport: { width: 390, height: 844 } })).newPage();
  try {
    await page.goto('/purchases/bills/new');
    await expect(box(page)).toBeEnabled();
    await grow(page, 700, 'prepend');
    await box(page).evaluate((n) => { window.scrollBy(0, n.getBoundingClientRect().bottom - window.innerHeight + 4); });
    await box(page).evaluate((n: HTMLElement) => { n.focus({ preventScroll: true }); });
    await expect.poll(() => over(page)).toBeLessThanOrEqual(1);
  } finally {
    await firefox.close();
  }
});
