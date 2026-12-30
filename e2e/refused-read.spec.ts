// RAD-277: a read the server refuses says so and offers no Try again, on a list and on a record opened by address; a read
// that never arrives still says to check the connection.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ expectedStatuses: [403] });

const ROLE = 'refused_read';
const REFUSED = 'You can’t see this. Ask an admin if you need to.';

async function signedIn(page: Page, baseURL: string, role: string) {
  const own = await apiSignIn(baseURL, (await seedPerson(role)).email);
  await page.context().addCookies((await own.storageState()).cookies);
  await own.dispose();
}

test('without the right, a list and a record page say so and offer no Try again', async ({ page, baseURL }) => {
  await seedRole(ROLE, `E2E refused ${randomUUID().slice(0, 6)}`, ['session:read']);
  await signedIn(page, baseURL!, ROLE);
  await page.goto('/sales/quotes');
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(REFUSED);
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);

  await page.goto(`/sales/quotes/${randomUUID()}`);
  await expect(page.getByRole('heading', { name: 'You can’t open this' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(REFUSED);
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);

  await page.goto(`/crm/leads/${randomUUID()}`);
  await expect(page.getByRole('heading', { name: 'You can’t open this' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
});

const EDITED = ['accounts/expenses', 'purchases/bills', 'purchases/orders', 'purchases/receipts', 'purchases/returns', 'sales/deliveries',
  'sales/delivery-returns', 'sales/invoices', 'sales/orders', 'sales/quotes', 'stock/adjustments', 'stock/counts'];

test.describe('an edit page whose record is not there', () => {
  test.use({ storageState: stateFor('owner'), expectedStatuses: [404] });
  test('says so under a heading, with Try again, on every one', async ({ page }) => {
    for (const at of EDITED) {
      await page.goto(`/${at}/${randomUUID()}/edit`);
      await expect(page.getByRole('main').getByRole('heading', { level: 1 }), at).toBeVisible();
      await expect(page.getByRole('main').getByRole('button', { name: 'Try again' }), at).toBeVisible();
    }
  });
});

test('a list whose read is cut off says to check the connection', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, 'sales');
  await page.route(/\/api\/sales\/quotes\?/, (route) => route.abort('aborted'));
  await page.goto('/sales/quotes');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('The list could not be loaded. Check the connection, then try again.');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('a screen that fails inside the app keeps the top bar', async ({ page, baseURL, pageProblems }) => {
  await signedIn(page, baseURL!, 'sales');
  // An answer with nothing in it, which the screen can't draw.
  await page.route(/\/api\/sales\/quotes\/[0-9a-f-]{36}/, (route) => route.fulfill({ json: {} }));
  await page.goto(`/sales/quotes/${randomUUID()}`);
  await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main menu' })).toBeVisible();
  // The crash is this test's own; React reports it to the console.
  expect(pageProblems.join('\n')).toContain('console error');
  pageProblems.length = 0;
});
