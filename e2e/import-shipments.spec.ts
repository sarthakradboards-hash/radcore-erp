// RAD-278 (D-001): an import shipment can't be saved without its bill of lading and a goods receipt.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('a new shipment asks for what is missing', async ({ page }) => {
  await page.goto('/purchases/shipments');
  await page.getByRole('link', { name: 'New shipment' }).first().click();
  await page.getByRole('button', { name: 'Save shipment' }).click();
  await expect(page.getByText('Write the bill of lading or airway bill.').first()).toBeVisible();
  await expect(page.getByText('Add at least one goods receipt.').first()).toBeVisible();
});
