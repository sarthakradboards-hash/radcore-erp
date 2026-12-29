// RAD-170 (on RAD-166's #765): step 5 of the move from Vyapar and the list of what it brought in. Nothing here is
// imported: the step posts once for the whole suite's books, so its rows are the database tests' to prove.
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('accounts') });

test('step 5 asks for its file, and the open documents are listed, by keyboard and at phone width', async ({ page }) => {
  await page.goto('/accounts/vyapar');
  await expect(page.getByRole('heading', { level: 2, name: 'Step 5: Open documents' })).toBeVisible();
  await page.getByRole('button', { name: 'Check the open documents file' }).press('Enter');
  await expect(page.getByLabel('Open documents file')).toBeFocused();

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/accounts/vyapar/documents');
  await expect(page.getByRole('heading', { level: 1, name: 'Open documents from Vyapar' })).toBeVisible();
  const bills = page.getByRole('button', { name: 'Purchase bill' });
  await bills.press('Enter');
  await expect(bills).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
});

test('step 6 asks for the TDS so far file', async ({ page }) => {
  await page.goto('/accounts/vyapar');
  await expect(page.getByRole('heading', { level: 2, name: 'Step 6: TDS so far' })).toBeVisible();
  await page.getByRole('button', { name: 'Check the TDS so far file' }).press('Enter');
  await expect(page.getByLabel('TDS so far file')).toBeFocused();
});
