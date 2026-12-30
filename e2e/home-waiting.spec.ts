// RAD-194, in a real browser: Home's "Waiting for you" counts. Two roles that hold different keys see different steps (a seller
// the sales ones, a buyer the purchasing ones, neither the other's), and a count is exactly the list it opens: the draft quotes
// the home page counts are the draft quotes the Quotes screen then lists, which the api's own list confirms.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, type Person } from './people.ts';

test.describe.configure({ mode: 'serial' });

const R = randomUUID().slice(0, 6).toUpperCase();
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
let seller: Person;
let buyer: Person;

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  await page.context().clearCookies();
  const a = await apiSignIn(baseURL, who.email);
  await page.context().addCookies((await a.storageState()).cookies);
  await a.dispose();
}

async function send<T>(api: APIRequestContext, path: string, data: unknown): Promise<T> {
  const res = await api.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

/** Every draft quote the api lists, page after page. */
async function draftQuotes(api: APIRequestContext): Promise<number> {
  let n = 0;
  let after: string | undefined;
  do {
    const res = await api.get(`/api/sales/quotes?input=${enc({ filter: { status: 'draft' }, limit: 100, ...(after === undefined ? {} : { after }) })}`);
    expect(res.status()).toBe(200);
    const page = (await res.json()) as { items: unknown[]; next: string | null };
    n += page.items.length;
    after = page.next ?? undefined;
  } while (after !== undefined);
  return n;
}

test.beforeAll(async ({ baseURL }) => {
  await seedRole('home_seller', 'E2E home, sales', ['session:read', 'sales:read']);
  await seedRole('home_buyer', 'E2E home, purchasing', ['session:read', 'purchasing:read']);
  seller = await seedPerson('home_seller', { name: `E2E Seller ${R}` });
  buyer = await seedPerson('home_buyer', { name: `E2E Buyer ${R}` });
  // A draft quote of the run's own, so there is something to count.
  const admin = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Admin ${R}` })).email);
  try {
    const { categories } = (await (await admin.get(`/api/item-categories?input=${enc({})}`)).json()) as { categories: { id: string }[] };
    const categoryId = categories[0]?.id ?? (await send<{ id: string }>(admin, '/item-categories', { name: `Home goods ${R}` })).id;
    const { units } = (await (await admin.get(`/api/units-of-measure?input=${enc({})}`)).json()) as { units: { code: string }[] };
    const item = await send<{ id: string }>(admin, '/items', { sku: `HW-${R}`, name: `Home item ${R}`, categoryId, hsn: '8471', unit: units[0]!.code,
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
    const party = await send<{ id: string }>(admin, '/parties', { name: `Home customer ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
    await send(admin, '/sales/quotes', { partyId: party.id, businessDate: new Date().toISOString().slice(0, 10), validUntil: null, notes: null,
      lines: [{ itemId: item.id, qty: '1', rate: '150', discountPercent: '0' }] });
  } finally {
    await admin.dispose();
  }
});

test('a seller and a buyer see different steps, and each only their own', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, seller);
  await page.goto('/');
  const waiting = page.getByRole('region', { name: 'Waiting for you' });
  await expect(waiting.getByRole('link', { name: /Draft quotes to send/ })).toBeVisible();
  await expect(waiting.getByRole('link', { name: /Confirmed orders to deliver/ })).toBeVisible();
  await expect(waiting.getByRole('link', { name: /Purchase orders to receive/ })).toHaveCount(0);
  await expectAccessible(page);

  await signedIn(page, baseURL!, buyer);
  await page.goto('/');
  await expect(waiting.getByRole('link', { name: /Purchase orders to receive/ })).toBeVisible();
  await expect(waiting.getByRole('link', { name: /Purchase bills to match and post/ })).toBeVisible();
  await expect(waiting.getByRole('link', { name: /Draft quotes to send/ })).toHaveCount(0);
});

test('a count is the list it opens: the home page, the api and the Quotes screen agree', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, seller);
  await page.goto('/');
  const link = page.getByRole('region', { name: 'Waiting for you' }).getByRole('link', { name: /Draft quotes to send/ });
  const shown = Number(await link.locator('.waiting-n').innerText());
  expect(shown).toBeGreaterThanOrEqual(1);
  const api = await apiSignIn(baseURL!, seller.email);
  try {
    expect(await draftQuotes(api)).toBe(shown);
  } finally {
    await api.dispose();
  }
  await link.click();
  await expect(page).toHaveURL(/\/sales\/quotes\?status=draft$/);
  await expect(page.getByRole('button', { name: /^Draft/ })).toHaveAttribute('aria-pressed', 'true');
  // The header row, one row per draft quote, then the totals row.
  await expect(page.getByRole('row')).toHaveCount(shown + 2);
  // Drafts have no total yet: the foot is blank, not ₹0.00.
  await expect(page.getByRole('row').last()).not.toContainText('₹');
});

test('the quotes list narrows by party name and by date range (RAD-208)', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, seller);
  await page.goto('/sales/quotes');
  const search = page.getByRole('search').getByLabel('Search by number or party');
  await search.fill(`home customer ${R}`);
  await page.getByRole('search').getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('cell', { name: `Home customer ${R}` })).toHaveCount(1);
  await search.fill(`nobody-${R}`);
  await page.getByRole('search').getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('cell', { name: 'No matching quotes' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByRole('cell', { name: `Home customer ${R}` })).toHaveCount(1);
  // A range that ends before it starts is refused beside its field and sends nothing.
  await search.fill('');
  await page.getByLabel('From date').fill('2026-12-31');
  await page.getByLabel('To date').fill('2026-01-01');
  await page.getByRole('search').getByRole('button', { name: 'Show' }).click();
  expect(await page.getByLabel('To date').evaluate((el: HTMLInputElement) => el.validationMessage)).toBe('The start date is after the end date');
  // Changing From (not only To) lifts the refusal; Clear puts every field back and shows the list again.
  await page.getByLabel('From date').fill('2026-01-01');
  expect(await page.getByLabel('To date').evaluate((el: HTMLInputElement) => el.validationMessage)).toBe('');
  await search.fill(`nobody-${R}`);
  await page.getByRole('search').getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'No matching quotes' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByRole('cell', { name: `Home customer ${R}` })).toHaveCount(1);
  // A record's page names it in the trail, not "Details".
  await page.getByRole('row').filter({ hasText: `Home customer ${R}` }).getByRole('link').first().click();
  await expect(page.getByRole('navigation', { name: 'You are here' }).getByText('Draft')).toBeVisible();
  await expectAccessible(page);
});
