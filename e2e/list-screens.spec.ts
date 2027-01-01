// Four list screens the review faulted (RAD-278): one search and filter bar, the jobs' List/Board switch by the title on a phone,
// and every stage of the leads board on a laptop.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('on a phone the jobs switch is above the list, and the search bar folds its filters', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/workshop/jobs');
  const board = page.getByRole('link', { name: 'Board', exact: true });
  await expect(board).toBeVisible();
  expect((await board.boundingBox())!.y).toBeLessThan((await page.getByRole('button', { name: /^Filters/ }).boundingBox())!.y);
  // The switch and New job share the title's row without pushing a narrow phone sideways.
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.goto('/stock/on-hand');
  const place = page.getByRole('combobox', { name: 'Place', exact: true });
  await expect(page.getByRole('searchbox', { name: 'Item’s SKU or name' })).toBeVisible();
  await expect(place).toBeHidden();
  await page.getByRole('button', { name: /^Filters/ }).click();
  await expect(place).toBeVisible();
});

test('at 1280 the jobs board keeps columns wide enough for the time left', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/workshop/jobs/board');
  expect((await page.locator('.board-column').first().boundingBox())!.width).toBeGreaterThanOrEqual(224);
});

for (const width of [1280, 1366]) {
  test(`at ${width} the leads board shows all six stages`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/crm/board');
    await expect(page.getByRole('heading', { name: 'Lost', exact: true })).toBeInViewport({ ratio: 1 });
    expect(await page.locator('.board').evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(0);
  });
}
