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
  // Said once the list has refreshed and the box holds the new party.
  await expect(page.getByText(`Arjun ${R} is added`)).toBeAttached();
  await expect(box).toHaveValue(`Arjun ${R}`);

  await box.fill(`Meera ${R}`);
  await page.getByRole('option', { name: 'Create and edit…' }).click();
  const dialog = page.getByRole('dialog', { name: 'New party' });
  await expect(dialog.getByLabel('Name')).toHaveValue(`Meera ${R}`);
  await dialog.getByLabel('State').selectOption('29');
  await page.setViewportSize({ width: 320, height: 640 });
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'New party' }).click();
  await expect(dialog).toBeHidden();
  await expect(box).toHaveValue(`Meera ${R}`);
  await expect(page).toHaveURL(/\/sales\/invoices\/new$/); // the invoice wasn't sent or left

  await box.fill(R);
  await page.getByRole('option', { name: 'Search more…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: `Arjun ${R}` }).click();
  await expect(box).toHaveValue(`Arjun ${R}`);

  await page.goto('/admin/parties');
  await page.getByRole('searchbox', { name: 'Search by name or GSTIN' }).fill(R);
  await page.getByRole('searchbox', { name: 'Search by name or GSTIN' }).press('Enter');
  await expect(page.getByRole('link', { name: `Arjun ${R}` })).toBeVisible();
  await expect(page.getByRole('link', { name: `Meera ${R}` })).toBeVisible();
});

test('without parties:write the list offers no create', async ({ page, baseURL }) => {
  await seedRole(NO_WRITE, 'E2E invoices without party write', ['session:read', 'parties:read', 'invoices:read', 'invoices:write']);
  await signIn(page, baseURL!, NO_WRITE);
  await page.goto('/sales/invoices/new');
  await page.getByRole('combobox', { name: 'Customer' }).fill(`Nobody ${R}`);
  await expect(page.getByRole('option', { name: 'Search more…' })).toBeVisible();
  await expect(page.getByRole('option', { name: /Create/ })).toHaveCount(0);
});
