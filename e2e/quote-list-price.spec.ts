// RAD-277: a quote or order line takes the item's list price, a typed rate is kept, and an item with no price to put in
// the box says so (the item and price reads are answered in place, with made-up records).
import { writeFileSync } from 'node:fs';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ITEMS = [1, 2, 3].map((n) => ({ id: id(n), name: `Made-up battery ${n}`, sku: `MADE-UP-${n}` }));
// The first item has a list price, the second none, the third one that includes GST.
const PRICES = [{ rate: '499.000000', taxInclusive: false }, { rate: null, taxInclusive: null }, { rate: '590.000000', taxInclusive: true }];

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\/(items(\/[^/?]+)?|sales\/price)(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/items')) return route.fulfill({ json: { items: ITEMS, next: null } });
    if (url.pathname.includes('/items/')) return route.fulfill({ json: ITEMS.find((i) => url.pathname.endsWith(i.id)) });
    const price = PRICES[ITEMS.findIndex((i) => i.id === url.searchParams.get('itemId'))];
    return route.fulfill({ json: { priceListId: null, versionId: null, ...price } });
  });
});

for (const path of ['/sales/quotes/new', '/sales/orders/new']) {
  test(`${path}: the rate is the list price, and an item without one leaves the box empty, saying why`, async ({ page }) => {
    await page.goto(path);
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
      await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
    }
  });
}

test.describe('without prices:read', () => {
  const ROLE = 'e2e_quote_no_prices';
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
    await page.goto('/sales/quotes/new');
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
