// RAD-277: a form for a new record is shown only to someone who may save it. Anyone else is told before filling it in.
import { type APIRequestContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

type State = Awaited<ReturnType<APIRequestContext['storageState']>>;
let state: State;

test.beforeAll(async ({ baseURL }) => {
  await seedRole('may_not_save', 'E2E may save nothing', ['session:read']);
  const api = await apiSignIn(baseURL!, (await seedPerson('may_not_save')).email);
  state = await api.storageState();
  await api.dispose();
});

const FORMS = ['/sales/quotes/new', '/sales/orders/new', '/sales/invoices/new', '/purchases/returns/new', '/stock/adjustments/new',
  '/stock/counts/new', '/stock/transfers/new', '/stock/job-work/new', '/stock/job-work/receipts/new', '/accounts/journal/new',
  '/purchases/bills/new', '/purchases/orders/new', '/crm/leads/new', '/sales/bookings/new', '/accounts/transfers/new'];

test.describe('the permission matrix', () => {
  test.use({ expectedStatuses: [403] });
  test('says a role may not open it, not Loading', async ({ page }) => {
    await page.context().addCookies(state.cookies);
    await page.goto('/admin/permissions');
    await expect(page.getByRole('heading', { level: 1, name: 'You can’t open this' })).toBeVisible();
  });
});

test('/accounts/expenses/new says the person may not, with no form', async ({ page }) => {
  await page.context().addCookies(state.cookies);
  await page.goto('/accounts/expenses/new');
  await expect(page.getByRole('heading', { level: 1, name: 'You can’t open this' })).toBeVisible();
  await expect(page.getByRole('main').locator('form')).toHaveCount(0);
});

for (const path of FORMS) {
  test(`${path} says the person may not save, with no form`, async ({ page }) => {
    await page.context().addCookies(state.cookies);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'You can’t open this' })).toBeVisible();
    await expect(page.getByText('Your role can’t save this, so the form isn’t shown.')).toBeVisible();
    await expect(page.getByRole('main').locator('form')).toHaveCount(0);
  });
}
