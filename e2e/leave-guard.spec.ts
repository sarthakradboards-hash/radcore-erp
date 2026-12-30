// RAD-277: a half-filled form asks before it is lost, and nothing else asks. An empty ticket's button says what is missing.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('owner') });

/** Answers every "leave?" question the same way, and counts them. */
function answers(page: Page, yes: boolean) {
  const asked: string[] = [];
  page.on('dialog', (d) => { asked.push(d.type()); void (yes ? d.accept() : d.dismiss()); });
  return asked;
}

test('a link asks, and staying keeps the typing', async ({ page }) => {
  const asked = answers(page, false);
  await page.goto('/sales/quotes/new');
  const notes = page.getByRole('textbox', { name: 'Notes' });
  await notes.fill('Half typed');
  await page.getByRole('link', { name: 'Back to the list' }).click();
  expect(asked).toEqual(['confirm']);
  await expect(page).toHaveURL(/\/sales\/quotes\/new$/);
  await expect(notes).toHaveValue('Half typed');
});

test('closing a dialog with typing in it asks, by Escape, × and Cancel', async ({ page }) => {
  await page.goto('/admin/parties');
  await page.getByRole('button', { name: 'New party' }).click();
  const dialog = page.getByRole('dialog', { name: 'New party' });
  await dialog.getByLabel('Name').fill('Half typed');
  const asked = answers(page, false);
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(asked).toEqual(['confirm', 'confirm', 'confirm']);
  await expect(dialog.getByLabel('Name')).toHaveValue('Half typed');
  page.removeAllListeners('dialog');
  answers(page, true);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('a filter never asks', async ({ page }) => {
  const asked = answers(page, false);
  await page.goto('/accounts/journal');
  await page.getByLabel('From', { exact: true }).fill('2026-04-01');
  await page.getByRole('navigation', { name: 'You are here' }).getByRole('link').first().click();
  await expect(page).not.toHaveURL(/\/accounts\/journal/);
  expect(asked).toEqual([]);
});

test('no question after a save', async ({ page }) => {
  const asked = answers(page, false);
  await page.goto('/admin/parties');
  await page.getByRole('button', { name: 'New party' }).click();
  const dialog = page.getByRole('dialog', { name: 'New party' });
  const name = `Leave ${Date.now()}`;
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('checkbox', { name: 'Customer' }).check();
  await dialog.getByLabel('State', { exact: true }).selectOption('27');
  await dialog.getByRole('button', { name: 'Save party' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', { name }).click();
  await page.getByLabel('Phone').fill('9800000000');
  await page.getByRole('button', { name: 'Save party' }).click();
  await expect(page.getByText('The party is saved').first()).toBeAttached();
  await page.getByRole('link', { name: 'All parties' }).click();
  await expect(page).toHaveURL(/\/admin\/parties$/);
  expect(asked).toEqual([]);
});

test('an empty ticket’s button says what is missing and sends nothing', async ({ page }) => {
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/')) sent.push(r.url()); });
  await page.goto('/sales/quick-bill');
  await page.getByRole('button', { name: 'Go to payment' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The ticket is empty' })).toBeVisible();
  await page.goto('/sales/invoices/new');
  await page.getByRole('button', { name: 'Save the invoice' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The ticket is empty' })).toBeVisible();
  expect(sent.filter((u) => /quick-bill|invoices|bills/.test(u) && !/preview/.test(u))).toEqual([]);
});
