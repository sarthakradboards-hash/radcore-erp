// RAD-277: a half-filled form asks before it is lost, and nothing else asks. An empty ticket's button says what is missing.
import { randomUUID } from 'node:crypto';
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
  await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Quotes' }).click();
  expect(asked).toEqual(['confirm']);
  await expect(page).toHaveURL(/\/sales\/quotes\/new$/);
  await expect(notes).toHaveValue('Half typed');
});

test('a dialog with nothing typed closes at once, on every way out', async ({ page }) => {
  const asked = answers(page, false);
  await page.goto('/admin/parties');
  const dialog = page.getByRole('dialog', { name: 'New party' });
  const ways = [() => page.keyboard.press('Escape'), () => dialog.getByRole('button', { name: 'Close' }).click(),
    () => dialog.getByRole('button', { name: 'Cancel' }).click(), () => page.mouse.click(5, 5)];
  for (const close of ways) {
    await page.getByRole('button', { name: 'New party' }).click();
    await expect(dialog).toBeVisible();
    await close();
    await expect(dialog).toBeHidden();
  }
  expect(asked).toEqual([]);
});

test('Back asks, staying keeps the typing, and leaving goes back', async ({ page, browserName }) => {
  await page.goto('/sales/quotes');
  await page.getByRole('link', { name: 'New quote' }).click();
  const notes = page.getByRole('textbox', { name: 'Notes' });
  await notes.click();
  await notes.fill('Half typed');
  const asked = answers(page, false);
  // WebKit is not asked (leave-guard.ts): one press goes to the list, never out of the app.
  if (browserName === 'webkit') {
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(/\/sales\/quotes$/);
    expect(asked).toEqual([]);
    return;
  }
  // Not page.goBack(): it waits for a navigation that is refused here.
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(['confirm']);
  await expect(page).toHaveURL(/\/sales\/quotes\/new$/);
  await expect(notes).toHaveValue('Half typed');
  page.removeAllListeners('dialog');
  answers(page, true);
  await notes.click(); // the browser refuses a second time only after the person has touched the page again
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/sales\/quotes$/);
});

test('an outside click on a dialog with typing asks', async ({ page }) => {
  const asked = answers(page, false);
  await page.goto('/admin/parties');
  await page.getByRole('button', { name: 'New party' }).click();
  const name = page.getByRole('dialog', { name: 'New party' }).getByLabel('Name');
  await name.fill('Half typed');
  await page.mouse.click(5, 5);
  expect(asked).toEqual(['confirm']);
  await expect(name).toHaveValue('Half typed');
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
  await page.locator('header .shell-apps').click();
  await expect(page).not.toHaveURL(/\/accounts\/journal/);
  expect(asked).toEqual([]);
});

/** A customer of this test's own, edited in its page's dialog. */
async function partyPage(page: Page, baseURL: string) {
  const res = await page.request.post('/api/parties', { headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL).origin }, data: {
    name: `Leave ${randomUUID().slice(0, 8)}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
    addressLine1: null, addressLine2: null, city: null, pincode: null } });
  expect(res.status(), await res.text()).toBe(200);
  return `/admin/parties/${((await res.json()) as { id: string }).id}`;
}

// The period lock's two forms are an admin's (books:lock), not the owner's.
test.describe(() => {
  test.use({ storageState: stateFor('admin') });
  test('two half-filled forms on a page ask once, whichever the answer', async ({ page }) => {
    await page.goto('/accounts/period');
    const reason = page.getByRole('textbox', { name: /^Reason/ });
    await reason.nth(0).fill('Half');
    await reason.nth(1).fill('Typed');
    const home = page.locator('header .shell-apps');
    const asked = answers(page, false);
    await home.click();
    expect(asked).toEqual(['confirm']);
    page.removeAllListeners('dialog');
    const again = answers(page, true);
    await home.click();
    await expect(page).not.toHaveURL(/\/accounts\/period/);
    expect(again).toEqual(['confirm']);
  });
});

test('no question after a save', async ({ page, baseURL }) => {
  const asked = answers(page, false);
  await page.goto(await partyPage(page, baseURL!));
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Phone').fill('9800000000');
  await page.getByRole('button', { name: 'Save party' }).click();
  await expect(page.getByText('The party is saved').first()).toBeAttached();
  await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Parties' }).click();
  await expect(page).toHaveURL(/\/admin\/parties$/);
  expect(asked).toEqual([]);
});

test('an empty ticket’s button says what is missing and sends nothing', async ({ page }) => {
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/')) sent.push(r.url()); });
  await page.goto('/sales/quick-bill');
  await page.getByRole('button', { name: 'Go to payment' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The ticket is empty' })).toBeVisible();
  await page.goto('/sales/invoices/new-items');
  await page.getByRole('button', { name: 'Save the invoice' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The ticket is empty' })).toBeVisible();
  expect(sent.filter((u) => /quick-bill|invoices|bills/.test(u) && !/preview/.test(u))).toEqual([]);
});
