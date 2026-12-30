// RAD-277: a form with a group of fields narrows with the window after it has loaded (WebKit once kept its desktop width).
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('the walk-in and intake forms narrow with the window', async ({ page }) => {
  for (const path of ['/crm/walk-in', '/workshop/intake']) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(path);
    await expect(page.locator('form fieldset legend').first()).toBeVisible();
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});
