// RAD-277: on a new quote the choice list lies over the page, clear of the Save bar; the rate comes from the price list, and
// an item with none says so (those reads are answered in place). A draft missing a GST rate says so at the first press.
import { randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ITEMS = Array.from({ length: 12 }, (_, n) => ({ id: id(n + 1), name: `Made-up battery ${n + 1}`, sku: `MADE-UP-${n + 1}` }));

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\/(items(\/[^/?]+)?|sales\/price)(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/items')) return route.fulfill({ json: { items: ITEMS, next: null } });
    if (url.pathname.includes('/items/')) return route.fulfill({ json: ITEMS.find((i) => url.pathname.endsWith(i.id)) });
    const listed = decodeURIComponent(url.search).includes(ITEMS[0]!.id);
    return route.fulfill({ json: { priceListId: null, versionId: null, rate: listed ? '499.000000' : null, taxInclusive: listed ? false : null } });
  });
});

test('the item list lies over the page, on the screen and clear of the Save bar', async ({ page }) => {
  for (const [width, height] of [[320, 640], [390, 700], [1366, 700]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/sales/quotes/new');
    const box = page.getByRole('combobox', { name: 'Item' });
    const save = page.getByRole('button', { name: 'Save the quote' });
    const below = page.getByRole('button', { name: 'Add a note' });
    await box.focus();
    const before = await below.evaluate((e) => e.offsetTop);
    await box.pressSequentially('made');
    const list = page.getByRole('listbox').filter({ visible: true });
    await expect(list.getByRole('option')).toHaveCount(12);
    expect(await below.evaluate((e) => e.offsetTop), `${width}: nothing below moves`).toBe(before);
    const [l, b, s] = [(await list.boundingBox())!, (await box.boundingBox())!, (await save.boundingBox())!];
    expect(l.x, `${width}`).toBeGreaterThanOrEqual(0);
    expect(l.x + l.width, `${width}`).toBeLessThanOrEqual(width);
    expect(l.y, `${width}`).toBeGreaterThanOrEqual(0);
    expect(l.y + l.height, `${width}`).toBeLessThanOrEqual(height);
    // Over the box, or under it and above the bar.
    expect(l.y < b.y ? l.y + l.height <= b.y : l.y + l.height <= s.y, `${width}: the list ${l.y}+${l.height}, the box ${b.y}, Save ${s.y}`).toBe(true);
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
  }
});

test('the rate is the list price, and an item with none says so without an error', async ({ page }) => {
  await page.goto('/sales/quotes/new');
  const box = page.getByRole('combobox', { name: 'Item' });
  const rate = page.getByRole('textbox', { name: 'Rate' });
  await box.pressSequentially('made');
  await page.getByRole('option', { name: /Made-up battery 1 ?MADE-UP-1$/ }).click();
  await expect(rate).toHaveValue('499.00');
  await box.fill('made');
  await page.getByRole('option', { name: /Made-up battery 2 ?MADE-UP-2$/ }).click();
  await expect(rate).toHaveValue('');
  await expect(rate).toHaveAccessibleDescription('No list price; type one');
  await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
});

test('a draft whose item has no GST rate says so at the first press, naming the item', async ({ page, baseURL }) => {
  const u = randomUUID().slice(0, 6).toUpperCase();
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL! } });
    expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
    return ((await res.json()) as { id: string }).id;
  };
  // No spec adds a rate for this heading.
  const hsn = '97060000';
  const categoryId = await post('/item-categories', { name: `Unrated goods ${u}` });
  const itemId = await post('/items', { sku: `UR-${u}`, name: `Unrated part ${u}`, categoryId, hsn, unit: 'NOS', barcode: null,
    serialised: false, hasChassis: false, purchasePrice: '100' });
  const partyId = await post('/parties', { name: `Unrated customer ${u}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
  const quoteId = await post('/sales/quotes', { partyId, businessDate: indiaDate(new Date()), validUntil: null, notes: null,
    lines: [{ itemId, qty: '1', rate: '100', discountPercent: '0' }], texts: [] });

  await page.goto(`/sales/quotes/${quoteId}`);
  await page.getByRole('button', { name: 'Mark as sent', exact: true }).click();
  const said = page.getByRole('alert');
  await expect(said).toContainText(`Unrated part ${u}: No GST rate covers HSN ${hsn}`);
  await expect(said.getByRole('link', { name: 'Open GST rates' })).toHaveAttribute('href', '/admin/gst-rates');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
