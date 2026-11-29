// The GST rates screen (RAD-99; Refs RAD-154) loads and saves a rate. No journey opened it, so a form schema that threw
// as the page loaded reached dev. The HSN is under chapter 00, which no item has, and new each run, so no other
// journey's rate changes.
import { randomInt } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('the admin opens GST rates and adds a rate', async ({ page }) => {
  const hsn = `00${String(randomInt(1_000_000)).padStart(6, '0')}`;
  await page.goto('/admin/gst-rates');
  await expect(page.getByRole('heading', { level: 1, name: 'GST rates' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Add or correct a rate' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('HSN code', { exact: true }).fill(hsn);
  await dialog.getByLabel('Rate (%)', { exact: true }).fill('18');
  await dialog.getByLabel('Notification', { exact: true }).fill('Made-up notification');
  await dialog.getByLabel('Reason', { exact: true }).fill('E2E: a new rate');
  await dialog.getByRole('button', { name: 'Save rate' }).click();
  await expect(dialog).toBeHidden();
  await page.getByLabel('Show HSN codes starting with').fill(hsn);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: hsn })).toContainText('18%');
});
