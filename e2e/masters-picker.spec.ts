// RAD-221: a party is created into Masters from an invoice without leaving it, by name alone or with the whole form,
// and someone without parties:write is offered neither.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const NO_WRITE = 'invoice_no_party';

async function signIn(page: Page, baseURL: string, role: string) {
  const api = await apiSignIn(baseURL, (await seedPerson(role)).email);
  await page.context().addCookies((await api.storageState()).cookies);
  await api.dispose();
}

test('a new customer is created from an invoice, by name or with the form, and is then in Masters', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, 'admin');
  await page.goto('/sales/invoices/new');
  const box = page.getByRole('combobox', { name: 'Customer' });

  await box.fill(`Arjun ${R}`);
  await page.getByRole('option', { name: `Create “Arjun ${R}”` }).click();
  await page.getByRole('button', { name: 'Add customer' }).click();
  // Said once the list has refreshed and the box holds the new party.
  await expect(page.getByText(`Arjun ${R} is added`)).toBeAttached();
  await expect(box).toHaveValue(`Arjun ${R}`);

  await box.fill(`Meera ${R}`);
  await page.getByRole('option', { name: 'Create and edit…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New party' });
  await expect(dialog.getByLabel('Name')).toHaveValue(`Meera ${R}`);
  await dialog.getByLabel('State', { exact: true }).selectOption('29');
  await page.setViewportSize({ width: 320, height: 640 });
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Save party' }).click();
  await expect(dialog).toBeHidden();
  await expect(box).toHaveValue(`Meera ${R}`);
  await expect(page).toHaveURL(/\/sales\/invoices\/new$/); // the invoice wasn't sent or left

  await box.fill(R);
  await page.getByRole('option', { name: 'Search more…' }).click();
  // Searching in the dialog must not send the invoice behind it.
  await page.getByRole('dialog').getByRole('searchbox').press('Enter');
  await expect(page.getByText('Choose a customer', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: `Arjun ${R}` })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: `Arjun ${R}` }).click();
  await expect(box).toHaveValue(`Arjun ${R}`);

  await page.goto('/admin/parties');
  await page.getByRole('searchbox', { name: 'Search by name or GSTIN' }).fill(R);
  await page.getByRole('searchbox', { name: 'Search by name or GSTIN' }).press('Enter');
  await expect(page.getByRole('link', { name: `Arjun ${R}` })).toBeVisible();
  await expect(page.getByRole('link', { name: `Meera ${R}` })).toBeVisible();
});

// RAD-266: the same from a new quote, as the owner, saved for the customer just made.
test('a new customer is created from a new quote, and the quote is saved for them', async ({ page, baseURL }) => {
  const admin = await apiSignIn(baseURL!, (await seedPerson('admin')).email);
  const post = async (url: string, data: object) => {
    const res = await admin.post(`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as { id: string };
  };
  const { id: categoryId } = await post('/item-categories', { name: `E2E quote picker ${R}` });
  await post('/items', { sku: `QP-${R}`, name: `Quote part ${R}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null,
    serialised: false, hasChassis: false, purchasePrice: '100' });
  await admin.dispose();
  await signIn(page, baseURL!, 'owner');

  await page.goto('/sales/quotes/new');
  const box = page.getByRole('combobox', { name: 'Customer' });
  await box.fill(`Kavya ${R}`);
  await page.getByRole('option', { name: `Create “Kavya ${R}”` }).click();
  await page.getByRole('button', { name: 'Add customer' }).click();
  await expect(box).toHaveValue(`Kavya ${R}`);
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(`Quote part ${R}`);
  await page.getByRole('option', { name: `Quote part ${R}` }).first().click();
  await line.getByLabel('Quantity').fill('1');
  await line.getByLabel('Rate').fill('150');
  await page.getByRole('button', { name: 'Save the quote', exact: true }).click();
  await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('main')).toContainText(`Kavya ${R}`);
});

test('without parties:write the list offers no create', async ({ page, baseURL }) => {
  await seedRole(NO_WRITE, 'E2E invoices without party write', ['session:read', 'parties:read', 'invoices:read', 'invoices:write']);
  await signIn(page, baseURL!, NO_WRITE);
  await page.goto('/sales/invoices/new');
  await page.getByRole('combobox', { name: 'Customer' }).fill(`Nobody ${R}`);
  await expect(page.getByRole('option', { name: 'Search more…' })).toBeVisible();
  await expect(page.getByRole('option', { name: /Create/ })).toHaveCount(0);
});

test('an item is created into Masters from a quote line', async ({ page, baseURL }) => {
  const admin = await apiSignIn(baseURL!, (await seedPerson('admin')).email);
  const made = await admin.post('/api/item-categories', { headers: { 'idempotency-key': randomUUID() }, data: { name: `E2E picker ${R}` } });
  expect(made.status(), await made.text()).toBe(200);
  await page.context().addCookies((await admin.storageState()).cookies);
  await admin.dispose();

  await page.goto('/sales/quotes/new');
  const box = page.getByRole('combobox', { name: 'Item' });
  await box.fill(`Bolt ${R}`);
  await page.getByRole('option', { name: 'Create and edit…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  await dialog.getByLabel('SKU').fill(`BOLT-${R}`);
  await dialog.getByLabel('Category').selectOption({ label: `E2E picker ${R}` });
  await dialog.getByLabel('HSN').fill('7318');
  await dialog.getByLabel('Unit').selectOption('NOS');
  await dialog.getByRole('button', { name: 'New item' }).click();
  await expect(dialog).toBeHidden();
  await expect(box).toHaveValue(`Bolt ${R}`);
  await page.goto('/admin/items');
  await expect(page.getByRole('cell', { name: `Bolt ${R}`, exact: true })).toBeVisible();
});

test.describe('when the server refuses', () => {
  test.use({ expectedStatuses: [409, 500] });

  test('a refused one-click create says why, and a failed search is not "no match"', async ({ page, baseURL }) => {
    await signIn(page, baseURL!, 'admin');
    const refuse = (status: number, code: string, message: string) => ({ status, contentType: 'application/json',
      body: JSON.stringify({ code, message, issues: [], requestId: 'e2e' }) });
    await page.goto('/sales/invoices/new');
    const box = page.getByRole('combobox', { name: 'Customer' });
    await box.fill(`Ravi ${R}`);
    await expect(page.getByRole('option', { name: `Create “Ravi ${R}”` })).toBeVisible();
    await page.route('**/api/parties', (route) => (route.request().method() === 'POST'
      ? route.fulfill(refuse(409, 'conflict', 'That party could not be added just now.')) : route.fallback()));
    await page.getByRole('option', { name: `Create “Ravi ${R}”` }).click();
    const dialog = page.getByRole('dialog', { name: `Add “Ravi ${R}” as a new customer?` });
    await dialog.getByRole('button', { name: 'Add customer' }).click();
    await expect(dialog).toContainText('That party could not be added just now.');
    await page.keyboard.press('Escape');
    // A pop-up that gives the cursor back doesn't open the list by itself (RAD-277).
    await expect(box).toBeFocused();
    await expect(box).toHaveAttribute('aria-expanded', 'false');

    // The same text again wouldn't open the list.
    await box.fill(`Ravi again ${R}`);
    await expect(page.getByRole('option', { name: 'Search more…' })).toBeVisible();
    await page.route('**/api/parties/find', (route) => route.fulfill(refuse(500, 'internal', 'Something went wrong.')));
    await page.getByRole('option', { name: 'Search more…' }).click();
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('The search could not be run');
  });
});

// RAD-236: a saved page address from before searches moved to a POST body still opens the plain list, not an error.
test('an old saved address with a search opens the admin parties and users lists, not an error', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, 'admin');
  await page.goto('/admin/parties?search=9876543210&phone=9876543210&input=%7B%22filter%22%3A%7B%22search%22%3A%22a%22%7D%7D');
  await expect(page.getByRole('heading', { name: 'Parties' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search by name or GSTIN' })).toHaveValue('');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  await page.goto('/admin/users?search=asha%40example.test&status=nonsense');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
});
