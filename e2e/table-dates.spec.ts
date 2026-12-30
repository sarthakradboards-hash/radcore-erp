// On a laptop and a tablet, a date in a list is on one line, and a list that fits needs no swiping (RAD-277).
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

// Lists whose rows come with the database, so there is a date to measure on each.
const PAGES = ['/accounts/tds/rates', '/admin/rcm-rules'];
// Ten columns don't fit a tablet, however they are spaced.
const WIDE_AT_768 = '/accounts/tds/rates';

for (const width of [768, 1366]) {
  test(`dates are whole and lists fit at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator('.kit-table .kit-date').first()).toBeVisible();
      const found = await page.evaluate(() => ({
        // A span broken over two lines has two boxes.
        broken: Array.from(document.querySelectorAll('.kit-table td .kit-date'), (d) => (d.getClientRects().length > 1 ? d.textContent : null)).filter(Boolean),
        swipes: Array.from(document.querySelectorAll('.kit-table-scroll'), (s) => s.scrollWidth - s.clientWidth).filter((more) => more > 1),
      }));
      expect(found.broken, path).toEqual([]);
      if (width !== 768 || path !== WIDE_AT_768) expect(found.swipes, path).toEqual([]);
    }
  });
}
