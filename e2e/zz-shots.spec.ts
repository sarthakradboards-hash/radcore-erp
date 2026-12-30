// DO NOT MERGE: pictures of the phone and tablet cards and the top bar (RAD-277).
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const PAGES = ['/admin/users', '/admin/items', '/admin/parties', '/admin/rcm-rules', '/admin/audit', '/sales/orders', '/sales/invoices', '/sales/quotes',
  '/purchases/orders', '/purchases/bills', '/stock/on-hand', '/workshop/jobs', '/accounts/journal', '/accounts/expense-categories', '/approvals', '/crm/leads', '/hr/employees'];

test('pictures', async ({ page }) => {
  test.setTimeout(600_000);
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.body.style.setProperty('font-family', 'Liberation Sans')));
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of PAGES) {
      await page.goto(path);
      await page.locator('h1').first().waitFor();
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `test-results/shots/${width}${path.replaceAll('/', '-')}.png` });
    }
  }
  await page.route('**/api/me/notifications/unread*', (r) => r.fulfill({ json: { unread: 12 } }));
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/accounts/journal');
    await expect(page.locator('.bell-count')).toHaveText('12');
    await page.locator('.shell-header').screenshot({ path: `test-results/shots/bar-${width}.png` });
  }
});
