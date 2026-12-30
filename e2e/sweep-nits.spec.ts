// RAD-277: small faults from the sweep of every page.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('the Change buttons on Permissions lie side by side, not over each other', async ({ page }) => {
  await page.goto('/admin/permissions');
  const buttons = page.getByRole('link', { name: /^Change / });
  await expect(buttons.first()).toBeVisible();
  const boxes = (await Promise.all((await buttons.all()).map(async (b) => (await b.boundingBox())!))).sort((a, b) => a.x - b.x);
  for (let i = 1; i < boxes.length; i += 1) expect(boxes[i]!.x).toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.width);
});

test.describe('a payslip link that doesn’t work', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('still has a page heading', async ({ page }) => {
    await page.goto('/l/payslip');
    // Not Next's page announcer, a permanent empty alert.
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});
