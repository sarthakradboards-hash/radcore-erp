// RAD-243 (MST-07, AC-06): a party's page shows what they owe with a link to their statement, and their quotes, orders,
// deliveries, invoices and payments in tabs. A list is read only when its tab is open, and only by someone holding its key.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedOwnScope, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
let partyId = '';

async function send<T>(api: APIRequestContext, path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await api.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  await openYearFor(today);
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const { id: categoryId } = await send<{ id: string }>(r, '/item-categories', { name: `History goods ${R}` });
    const { units } = (await (await r.get(`/api/units-of-measure?input=${enc({})}`)).json()) as { units: { code: string }[] };
    const item = await send<{ id: string }>(r, '/items', { sku: `HI-${R}`, name: `History item ${R}`, categoryId, hsn: '8471', unit: units[0]!.code,
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
    partyId = (await send<{ id: string }>(r, '/parties', { name: `History customer ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
    const lines = [{ itemId: item.id, qty: '1', rate: '150', discountPercent: '0' }];
    await send(r, '/sales/quotes', { partyId, businessDate: today, validUntil: null, notes: null, lines });
    await send(r, '/sales/orders', { partyId, businessDate: today, notes: null, lines });
    // A receipt with no bill to set it against: the customer is in credit by it.
    const accounts = (await (await r.get(`/api/money-accounts?input=${enc({})}`)).json()) as { items: { id: string; cash: boolean }[] };
    await send(r, '/payments', { kind: 'receipt', partyId, businessDate: today, amount: '25.00', accountId: accounts.items.find((a) => !a.cash)!.id });
  } finally {
    await admin.close();
  }
});

const main = (page: Page) => page.locator('#main');
const balance = (page: Page) => main(page).locator('dl[aria-label="Balance"]');
const rows = (page: Page, name: string) => main(page).getByRole('table', { name }).locator('tbody tr[data-row]');
/** The list and statement reads the page makes, by their first path segments. */
function reads(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (q) => {
    const m = /\/api\/(sales\/(?:quotes|orders|deliveries|invoices)(?=\?)|payments(?=\?)|parties\/[^/]+\/statement)/.exec(q.url());
    if (m !== null) seen.push(m[1]!.replace(/^parties\/.*\//, ''));
  });
  return seen;
}

test('shows the balance, the statement link and each list in its tab, read only once opened', async ({ page }) => {
  const seen = reads(page);
  await page.goto(`/admin/parties/${partyId}`);
  await expect(balance(page)).toContainText('In advance or credit');
  await expect(balance(page)).toContainText('₹25.00');
  await expect(rows(page, 'Quotes')).toHaveCount(1);
  expect([...new Set(seen)].sort()).toEqual(['sales/quotes', 'statement']);

  // By keyboard: the arrows move along the tabs and open each.
  await main(page).getByRole('tab', { name: 'Quotes' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(rows(page, 'Orders')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(main(page).getByText('No deliveries here.')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(main(page).getByText('No invoices here.')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(rows(page, 'Payments')).toContainText('₹25.00');

  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);

  await main(page).getByRole('link', { name: 'Open statement' }).click();
  await expect(page).toHaveURL(new RegExp(`/accounts/collect/${partyId}$`));
});

test.describe('other people', () => {
  // Signed out to start with: a sign-in carrying the admin's cookie would end the admin's session.
  test.use({ storageState: { cookies: [], origins: [] } });
  async function as(page: Page, baseURL: string, role: string) {
    const own = await apiSignIn(baseURL, (await seedPerson(role)).email);
    await page.context().addCookies((await own.storageState()).cookies);
    await own.dispose();
  }

  test('with parties:read only there is no balance and no history, and neither is asked for', async ({ page, baseURL }) => {
    await seedRole('history_none', 'E2E history, parties only', ['session:read', 'parties:read']);
    await as(page, baseURL!, 'history_none');
    const seen = reads(page);
    await page.goto(`/admin/parties/${partyId}`);
    await expect(main(page).getByRole('heading', { level: 1, name: `History customer ${R}` })).toBeVisible();
    await expect(balance(page)).toHaveCount(0);
    await expect(main(page).getByRole('tab')).toHaveCount(0);
    expect(seen).toEqual([]);
  });

  test.describe('a seller who does not manage the customer', () => {
    test.use({ expectedStatuses: [404] });
    test('sees no balance and no error', async ({ page, baseURL }) => {
      await seedRole('history_own', 'E2E history, own receivables', ['session:read', 'parties:read', 'receivables:read']);
      await seedOwnScope('history_own', 'receivables:read');
      await as(page, baseURL!, 'history_own');
      const refused = page.waitForResponse((r) => r.url().includes('/statement') && r.status() === 404);
      await page.goto(`/admin/parties/${partyId}`);
      await refused;
      await expect(balance(page)).toHaveCount(0);
      await expect(main(page).getByRole('link', { name: 'Open statement' })).toHaveCount(0);
      await expect(main(page).getByRole('alert')).toHaveCount(0);
    });
  });
});
