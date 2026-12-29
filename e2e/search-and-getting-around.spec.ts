// RAD-208: the search box (Ctrl+K, POST /search/find), in a real browser. Synthetic data only.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

test('Ctrl+K opens the search, which finds a party by name and opens it', async ({ page, request }) => {
  const made = await request.post('/api/parties', { headers: { 'idempotency-key': randomUUID(), origin: ORIGIN }, data: {
    name: `Findable ${R} Traders`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
    addressLine1: '1 Synthetic Lane', addressLine2: null, city: 'Pune', pincode: '411001' } });
  expect(made.status(), await made.text()).toBe(200);
  const { id } = (await made.json()) as { id: string };
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search' });
  await dialog.getByLabel('Find a party, item, job, lead or document').fill(`Findable ${R}`);
  const hit = dialog.getByRole('link', { name: new RegExp(`Party Findable ${R} Traders`) });
  await expect(hit).toBeVisible();
  await expectAccessible(page);
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`/admin/parties/${id}$`));
});

// RAD-261: the newer kinds, at the narrowest screen, by keyboard; and a person who may not see one of them.
test('the search finds a lead by name at 320 px by keyboard, and not for someone who may not see leads', async ({ page, request, browser }) => {
  const made = await request.post('/api/leads', { headers: { 'idempotency-key': randomUUID(), origin: ORIGIN },
    data: { name: `Lead ${R} Sharma`, phone: `+9198${String(Date.now()).slice(-8)}`, source: 'walk_in' } });
  expect(made.status(), await made.text()).toBe(200);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  const search = async (p: Page) => {
    await p.keyboard.press('Control+k');
    const dialog = p.getByRole('dialog', { name: 'Search' });
    await dialog.getByLabel('Find a party, item, job, lead or document').fill(`Lead ${R}`);
    return dialog;
  };
  const dialog = await search(page);
  const hit = dialog.getByRole('link', { name: new RegExp(`Lead Lead ${R} Sharma`) });
  await expect(hit).toBeVisible();
  await expectAccessible(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.keyboard.press('Tab');
  await expect(hit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);

  const other = await browser.newContext({ storageState: stateFor('stores') });
  const theirs = await other.newPage();
  await theirs.goto('/');
  await expect(theirs.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await expect((await search(theirs)).getByText('Nothing found.', { exact: true })).toBeVisible();
  await other.close();
});
