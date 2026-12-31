// RAD-277: a quote or order line takes the item's list price, a typed rate is kept, and an item with no price to put in
// the box says so (the item and price reads are answered in place, with made-up records).
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import type { Page, Response } from '@playwright/test';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ITEMS = [1, 2, 3].map((n) => ({ id: id(n), name: `Made-up battery ${n}`, sku: `MADE-UP-${n}` }));
// The first item has a list price, the second none, the third one that includes GST.
const PRICES = [{ rate: '499.000000', taxInclusive: false }, { rate: null, taxInclusive: null }, { rate: '590.000000', taxInclusive: true }];
// Every item's price on this day, and for an item that isn't made up, on any other.
const OLD_DAY = '2026-01-15';

/** The reply is in and the page has drawn twice since: a rate it was going to overwrite is overwritten by now. */
const applied = async (reply: Promise<Response>) => {
  const res = await reply;
  await res.finished();
  await res.frame().evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

/** A new form's date is filled when React takes the page over: letters typed before that are dropped. */
const openNew = async (page: Page, path: string) => {
  await page.goto(path);
  await expect(page.getByLabel('Date', { exact: true })).not.toHaveValue('');
};

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\/(items(\/[^/?]+)?|sales\/price)(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    // A read sends its input as JSON in ?input=.
    const input = JSON.parse(url.searchParams.get('input') ?? '{}') as { itemId?: string; on?: string };
    const made = ITEMS.findIndex((i) => i.id === (input.itemId ?? url.pathname.split('/').pop()));
    if (url.pathname.endsWith('/items')) return route.fulfill({ json: { items: ITEMS, next: null } });
    if (url.pathname.includes('/items/')) return made < 0 ? route.fallback() : route.fulfill({ json: ITEMS[made] });
    const price = input.on === OLD_DAY ? { rate: '450.000000', taxInclusive: false } : PRICES[made] ?? PRICES[0];
    return route.fulfill({ json: { priceListId: null, versionId: null, ...price } });
  });
});

for (const path of ['/sales/quotes/new', '/sales/orders/new']) {
  test(`${path}: the rate is the list price, and an item without one leaves the box empty, saying why`, async ({ page }) => {
    await openNew(page, path);
    const box = page.getByRole('combobox', { name: 'Item' });
    const rate = page.getByRole('textbox', { name: 'Rate' });
    await box.pressSequentially('made');
    await page.getByRole('option', { name: /Made-up battery 1 ?MADE-UP-1$/ }).click();
    await expect(rate).toHaveValue('499.00');
    for (const [n, why] of [[2, 'No list price; type one'], [3, 'includes GST']] as const) {
      await box.fill('made');
      await page.getByRole('option', { name: new RegExp(`Made-up battery ${n} ?MADE-UP-${n}$`) }).click();
      await expect(rate).toHaveValue('');
      await expect(rate).toHaveAccessibleDescription(new RegExp(why));
      // Seen, not only read out: a hidden hint is one pixel wide.
      for (const size of [{ width: 320, height: 640 }, { width: 1366, height: 800 }]) {
        await page.setViewportSize(size);
        expect((await page.getByText(new RegExp(why)).boundingBox())!.width, `${size.width}`).toBeGreaterThan(40);
      }
      await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
    }
  });
}

test('a filled rate follows the date, a typed one does not', async ({ page }) => {
  await openNew(page, '/sales/quotes/new');
  const rate = page.getByRole('textbox', { name: 'Rate' });
  const day = page.getByLabel('Date', { exact: true });
  await page.getByRole('combobox', { name: 'Item' }).pressSequentially('made');
  await page.getByRole('option', { name: /Made-up battery 1 ?MADE-UP-1$/ }).click();
  await expect(rate).toHaveValue('499.00');
  await day.fill(OLD_DAY);
  await expect(rate).toHaveValue('450.00');
  await rate.fill('425');
  const asked = page.waitForResponse((r) => r.url().includes('/api/sales/price'));
  await day.fill('2026-02-20');
  await applied(asked);
  await expect(rate).toHaveValue('425');
});

test('a saved quote keeps its rate when opened and when its customer changes', async ({ page, baseURL }) => {
  const u = randomUUID().slice(0, 6).toUpperCase();
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL! } });
    expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
    return ((await res.json()) as { id: string }).id;
  };
  const customer = (name: string) => post('/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
  const categoryId = await post('/item-categories', { name: `Priced goods ${u}` });
  const itemId = await post('/items', { sku: `PR-${u}`, name: `Priced part ${u}`, categoryId, hsn: '85076000', unit: 'NOS', barcode: null,
    serialised: false, hasChassis: false, purchasePrice: '100' });
  const partyId = await customer(`First customer ${u}`);
  await customer(`Second customer ${u}`);
  const quoteId = await post('/sales/quotes', { partyId, businessDate: indiaDate(new Date()), validUntil: null, notes: null,
    lines: [{ itemId, qty: '1', rate: '100', discountPercent: '0' }], texts: [] });

  const first = page.waitForResponse((r) => r.url().includes('/api/sales/price'));
  await page.goto(`/sales/quotes/${quoteId}/edit`);
  await applied(first);
  const rate = page.getByRole('textbox', { name: 'Rate' });
  await expect(rate).toHaveValue('100.00');
  const again = page.waitForResponse((r) => r.url().includes('/api/sales/price'));
  await page.getByRole('combobox', { name: 'Customer' }).fill(`Second customer ${u}`);
  await page.getByRole('option', { name: new RegExp(`^Second customer ${u}`) }).click();
  await applied(again);
  await expect(rate).toHaveValue('100.00');
});

test.describe('without prices:read', () => {
  const ROLE = 'quote_no_prices';
  test.use({ storageState: stateFor(ROLE) });
  test.beforeAll(async ({ baseURL }) => {
    await seedRole(ROLE, 'E2E quotes without prices', ['session:read', 'items:read', 'parties:read', 'company:read', 'sales:read', 'sales:write']);
    // The file the test's context reads must exist before the first request context is made, even empty.
    writeFileSync(stateFor(ROLE), JSON.stringify({ cookies: [], origins: [] }));
    const person = await apiSignIn(baseURL!, (await seedPerson(ROLE)).email);
    await person.storageState({ path: stateFor(ROLE) });
    await person.dispose();
  });

  test('a typed rate stays when the line takes another item', async ({ page }) => {
    await openNew(page, '/sales/quotes/new');
    const box = page.getByRole('combobox', { name: 'Item' });
    const rate = page.getByRole('textbox', { name: 'Rate' });
    await box.pressSequentially('made');
    await page.getByRole('option', { name: /Made-up battery 1 ?MADE-UP-1$/ }).click();
    await rate.fill('450');
    await box.fill('made');
    await page.getByRole('option', { name: /Made-up battery 2 ?MADE-UP-2$/ }).click();
    await expect(box).toHaveValue('Made-up battery 2');
    await expect(rate).toHaveValue('450');
  });
});
