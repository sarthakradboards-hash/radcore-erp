// RAD-170 (on RAD-166's credit note against an opening invoice). The opening document is faked in the browser: the step
// that imports one posts once for the whole suite's books, and the server's side is the database tests' to prove.
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('owner') });

const ID = '00000000-0000-4000-8000-000000000166';
const invoice = { id: ID, type: 'invoice', partyId: ID, partyName: 'Made-up Ravi', number: 'VY-7', date: '2026-02-15', dueDate: null,
  amount: '1180.00', settled: '0.00', open: '1180.00', placeOfSupply: '29',
  lines: [{ id: ID, gstRate: '18', taxable: '1000.00', tax: '180.00', left: { taxable: '1000.00', tax: '180.00' } }] };

test('an opening invoice offers a credit note by value, with an item on each line', async ({ page }) => {
  await page.route(`**/api/opening/documents/invoice/${ID}`, (route) => route.fulfill({ json: invoice }));
  await page.goto(`/accounts/vyapar/documents/invoice/${ID}`);
  await page.getByRole('link', { name: 'Credit note', exact: true }).press('Enter');
  await expect(page.getByText('Against Vyapar invoice VY-7, Made-up Ravi')).toBeVisible();
  await expect(page.getByRole('link', { name: 'New stock adjustment' })).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await page.getByLabel('Reason').fill('Made-up price correction');
  await page.getByLabel('Taxable value to credit').fill('100');
  await page.getByRole('button', { name: 'Save the credit note' }).press('Enter');
  await expect(page.getByText('Choose an item.')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
});
