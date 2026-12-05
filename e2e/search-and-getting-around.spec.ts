// RAD-208: the search box (Ctrl+K, GET /search), the breadcrumb and Home's numbers, in a real browser. Synthetic data only.
import { randomUUID } from 'node:crypto';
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
  await dialog.getByLabel('Find a party, invoice, quote, job or item').fill(`Findable ${R}`);
  const hit = dialog.getByRole('link', { name: new RegExp(`Party Findable ${R} Traders`) });
  await expect(hit).toBeVisible();
  await expectAccessible(page);
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`/admin/parties/${id}$`));
});

test('the breadcrumb names the module and the page', async ({ page }) => {
  await page.goto('/admin/parties');
  const crumb = page.getByRole('navigation', { name: 'You are here' });
  await expect(crumb).toContainText('Masters');
  await expect(crumb).toContainText('Parties');
});
