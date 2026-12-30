// RAD-277: what only a real browser can judge about the list tools and the boards. Runs in Firefox too: its date boxes
// are wider than Chromium's, and a fixed width cut the year off.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('the From and To boxes show the whole date, wide and on a phone', async ({ page }) => {
  for (const [width, height] of [[1366, 768], [360, 740], [320, 640]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/sales/invoices');
    if (width < 768) {
      // The button stays where it was when the filters open under it.
      const filters = page.getByRole('button', { name: 'Filters' });
      const before = (await filters.boundingBox())!;
      await filters.click();
      expect((await filters.boundingBox())!.y).toBe(before.y);
      // The search box fills its row up to the button, and no card is wider than the screen.
      const search = (await page.getByRole('searchbox').boundingBox())!;
      expect(before.x - (search.x + search.width), `gap at ${width}px`).toBeLessThanOrEqual(12);
      await page.getByRole('row').nth(1).waitFor();
      expect(await page.locator('.kit-table-scroll').evaluate((e) => e.scrollWidth - e.clientWidth), `cards at ${width}px`).toBeLessThanOrEqual(0);
    }
    for (const label of ['From date', 'To date']) {
      const box = page.getByLabel(label);
      await box.fill('2026-12-30');
      const short = await box.evaluate((el) => {
        const natural = el.cloneNode() as HTMLInputElement;
        natural.style.cssText = 'position: absolute; inline-size: max-content';
        el.after(natural);
        const missing = natural.offsetWidth - (el as HTMLInputElement).offsetWidth;
        natural.remove();
        return missing;
      });
      expect(short, `${label} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});

test('the pipeline board takes the whole of a wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/crm/board');
  await expect(page.getByRole('heading', { name: 'New', exact: true })).toBeVisible();
  expect((await page.locator('.board').boundingBox())!.width).toBeGreaterThan(1800);
});
