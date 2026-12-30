// RAD-277: a read the server refuses says so and offers no Try again, on a list and on a record opened by address; a read
// that never arrives still says to check the connection.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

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
  // The admin holds every write; the owner has no right to edit an expense, and is told so instead.
  test.use({ storageState: stateFor('admin'), expectedStatuses: [404] });
  test('says so under a heading, with Try again, on every one', async ({ page }) => {
    test.setTimeout(120_000);
    for (const at of EDITED) {
      await page.goto(`/${at}/${randomUUID()}/edit`);
      await expect(page.getByRole('main').getByRole('heading', { level: 1 }), at).toBeVisible();
      await expect(page.getByRole('main').getByRole('button', { name: 'Try again' }), at).toBeVisible();
    }
  });
});

test('a failed re-read keeps a half-edited form', async ({ browser, baseURL, pageProblems, page }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const post = async (path: string, data: unknown) => {
    const res = await admin.request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin } });
    expect(res.status(), await res.text()).toBe(200);
    return ((await res.json()) as { id: string }).id;
  };
  const u = randomUUID().slice(0, 6).toUpperCase();
  await openYearFor(indiaDate(new Date()));
  const categoryId = await post('/item-categories', { name: `Reread goods ${u}` });
  const itemId = await post('/items', { sku: `RR-${u}`, name: `Reread part ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false,
    hasChassis: false, purchasePrice: '100' });
  const partyId = await post('/parties', { name: `Reread customer ${u}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27',
    phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  const quote = await post('/sales/quotes', { partyId, businessDate: indiaDate(new Date()), validUntil: null, notes: null,
    lines: [{ itemId, qty: '1', rate: '100', discountPercent: '0' }] });
  await admin.close();

  await signedIn(page, baseURL!, 'sales');
  await page.goto(`/sales/quotes/${quote}/edit`);
  const notes = page.getByRole('textbox', { name: 'Notes' });
  await notes.fill('Half typed');
  let cuts = 0;
  await page.route((url) => url.pathname === `/api/sales/quotes/${quote}`, (route) => { cuts += 1; return route.abort(); });
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  // The read and its two retries.
  await expect.poll(() => cuts, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  await page.waitForTimeout(500);
  await expect(notes).toHaveValue('Half typed');
  pageProblems.length = 0; // the cut reads are this test's own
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

test.describe('when the server fails', () => {
  test.use({ storageState: stateFor('admin') });
  // Page, then the read that fails on it.
  const FAILS: [string, string][] = [['/accounts/bank', '/api/money-accounts'], ['/accounts/bank/reconciliation', '/api/money-accounts'],
    ['/accounts/payments/new', '/api/money-accounts'], ['/accounts/transfers/new', '/api/money-accounts'], ['/hr/hiring', '/api/hr/openings'],
    ['/account/sessions', '/api/me/sessions'], [`/workshop/jobs/${randomUUID()}`, '/api/jobs/']];
  test('each screen says the server failed, with Try again, and never blames a permission', async ({ page, pageProblems }) => {
    test.setTimeout(120_000);
    for (const [at, read] of FAILS) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.route((url) => url.pathname.startsWith(read), (route) => route.fulfill({ status: 500, json: {} }));
      await page.goto(at);
      await expect(page.getByRole('main').getByRole('button', { name: 'Try again' }), at).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('main').getByRole('heading', { level: 1 }), at).toBeVisible();
      await expect(page.getByRole('main'), at).not.toContainText(/permission|shown to you|can’t see/);
      // Pressing it by keyboard keeps the place: not back to the top of the document.
      await page.getByRole('main').getByRole('button', { name: 'Try again' }).press('Enter');
      expect(await page.evaluate(() => document.activeElement?.closest('main') !== null), at).toBe(true);
    }
    pageProblems.length = 0; // the failures are this test's own
  });
});
