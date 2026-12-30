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
  // All on one line, though some role names take two.
  expect(new Set(boxes.map((b) => Math.round(b.y))).size).toBe(1);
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

test.describe('at 320 px', () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test('the date in a reverse-charge rule’s heading stays on one line', async ({ page }) => {
    await page.goto('/admin/rcm-rules');
    await page.getByRole('button', { name: /^Correct / }).first().click();
    const date = page.getByRole('dialog').getByRole('heading').locator('span');
    await expect(date).toHaveText(/^\d{2}-\d{2}-\d{4}$/);
    expect(await date.evaluate((e) => e.getClientRects().length)).toBe(1);
  });

  test('a setting’s chosen value is shown whole, with no rule numbers on the page', async ({ page }) => {
    await page.goto('/admin/settings');
    await expect(page.getByText('Weekly off paid only after a day worked', { exact: true })).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(/\b(RC|CA|RAD|ADR)-\d/);
    await page.getByRole('button', { name: /Input credit from/ }).click();
    await page.getByRole('menuitem', { name: 'Change' }).click();
    const room = await page.getByRole('dialog').getByRole('combobox', { name: 'Input credit from' }).evaluate((box: HTMLSelectElement) => {
      const style = getComputedStyle(box);
      const ink = document.createElement('canvas').getContext('2d')!;
      ink.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      // 16 px for the arrow.
      return box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 16
        - Math.max(...Array.from(box.options, (o) => ink.measureText(o.text).width));
    });
    expect(room).toBeGreaterThanOrEqual(0);
  });
});
