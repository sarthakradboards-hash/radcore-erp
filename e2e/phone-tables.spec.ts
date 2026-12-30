// RAD-277: on a phone no list hides an amount, a status or a button off the side. Measured, at 320 px.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const LISTS = [
  '/accounts/bank', '/accounts/bank/reconciliation', '/accounts/collect', '/accounts/expense-categories', '/approvals', '/accounts/expenses', '/accounts/gst/filings',
  '/accounts/gst/payments', '/accounts/journal', '/accounts/payments', '/accounts/payments/approvals', '/accounts/transfers',
  '/accounts/vyapar/documents', '/accounts/vyapar/opening', '/admin/locations', '/admin/price-approvals', '/admin/price-lists',
  '/admin/users', '/crm/leads', '/crm/lists', '/crm/sources', '/hr/hiring', '/hr/leave', '/hr/payroll', '/hr/payroll-payments',
  '/purchases/approvals', '/purchases/bills', '/purchases/bills/approvals', '/purchases/receipts', '/sales/approvals',
  '/sales/online-orders', '/sales/quick-bill', '/sales/test-rides', '/service/my-jobs', '/service/technicians',
  '/stock/job-work/receipts', '/stock/on-hand', '/stock/online-items', '/stock/units', '/tasks/assets', '/tasks/routines',
];

test('every list fits a 320 px screen', async ({ page }) => {
  test.setTimeout(180_000);
  const wide: string[] = [];
  for (const path of LISTS) {
    await page.goto(path);
    await page.locator('h1').first().waitFor();
    await page.waitForLoadState('networkidle');
    const over = await page.locator('.kit-table-cards .kit-table-scroll, .kit-table-stack .kit-table-scroll').evaluateAll((all) => Math.max(0, ...all.map((e) => e.scrollWidth - e.clientWidth)));
    if (over > 0) wide.push(`${path} by ${over}px`);
  }
  expect(wide).toEqual([]);
  // Seeded rows are really there, so the measure above is not of empty tables.
  await page.goto('/admin/users');
  await expect(page.getByRole('row').nth(1)).toBeVisible();
});
