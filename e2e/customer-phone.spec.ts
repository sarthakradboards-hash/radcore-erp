// A customer's phone number (RAD-278): a quote's customer box finds them by the whole number (D-092), and "New party"
// says who already has it (D-071), without refusing: phones may be shared.
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('a customer is found by their full number, and New party warns that it is taken', async ({ page, baseURL }) => {
  const u = randomUUID().slice(0, 6).toUpperCase();
  const name = `Phone ${u}`;
  const phone = `96${randomInt(10_000_000, 99_999_999)}`;
  const made = await page.request.post('/api/parties', { headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin },
    data: { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone, email: null,
      addressLine1: null, addressLine2: null, city: 'Pune', pincode: null } });
  expect(made.status(), await made.text()).toBe(200);

  await page.goto('/sales/quotes/new');
  const customer = page.getByRole('combobox', { name: 'Customer' });
  await customer.fill(phone);
  await page.getByRole('option', { name }).click();
  await expect(customer).toHaveValue(name);

  await page.goto('/admin/parties');
  await page.getByRole('button', { name: 'New party' }).click();
  const dialog = page.getByRole('dialog', { name: 'New party' });
  await dialog.getByLabel('Phone', { exact: true }).fill(phone);
  await expect(dialog.getByRole('status').getByRole('link', { name: `${name}, Pune` })).toBeVisible();
});

test('Enter on a number nobody has saves nothing, and starts New party with it in the Phone box', async ({ page, baseURL }) => {
  const phone = `94${randomInt(10_000_000, 99_999_999)}`;
  await page.goto('/sales/quotes/new');
  await page.getByRole('combobox', { name: 'Customer' }).fill(phone);
  await expect(page.getByRole('option', { name: 'Create and edit…' })).toBeVisible();
  await expect(page.getByRole('option', { name: `Create “${phone}”` })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Customer' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New party' });
  await expect(dialog.getByLabel('Phone', { exact: true })).toHaveValue(phone);
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('');
  // A party saved by the fault would be named after the number.
  const found = await page.request.post('/api/parties/find', { headers: { origin: new URL(baseURL!).origin }, data: { filter: { search: phone }, limit: 5 } });
  expect(found.status(), await found.text()).toBe(200);
  expect(((await found.json()) as { items: unknown[] }).items).toEqual([]);
  // One digit short is still no name.
  await page.goto('/sales/quotes/new');
  await page.getByRole('combobox', { name: 'Customer' }).fill(phone.slice(1));
  await expect(page.getByRole('option', { name: 'Create and edit…' })).toBeVisible();
  await expect(page.getByRole('option', { name: `Create “${phone.slice(1)}”` })).toHaveCount(0);
});
