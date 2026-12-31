// RAD-277: on a new quote the choice list lies over the page, clear of the Save bar, and choosing from it marks nothing wrong
// (the item reads are answered in place, with made-up records). A draft missing a GST rate says so at the first press.
import { randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { listItems } from '@radcore/lib-stock/contract';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Read through the contract, so a made-up item can't lack a field the pages read.
const ITEMS = listItems.output.parse({ next: null, items: Array.from({ length: 12 }, (_, n) => ({ id: id(n + 1), name: `Made-up battery ${n + 1}`, sku: `MADE-UP-${n + 1}`,
  categoryId: id(900), hsn: '85076000', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, active: true, purchasePrice: null, pictures: [] })) }).items;

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\/(items(\/[^/?]+)?)(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/items')) return route.fulfill({ json: { items: ITEMS, next: null } });
    return route.fulfill({ json: ITEMS.find((i) => url.pathname.endsWith(i.id)) });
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
    const before = await below.evaluate((e) => (e as HTMLElement).offsetTop);
    await box.pressSequentially('made');
    const list = page.getByRole('listbox').filter({ visible: true });
    await expect(list.getByRole('option', { name: /^Made-up/ })).toHaveCount(12);
    expect(await below.evaluate((e) => (e as HTMLElement).offsetTop), `${width}: nothing below moves`).toBe(before);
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

test('the list stays clear of the Save bar held at the foot of the screen', async ({ page }) => {
  const parties = Array.from({ length: 12 }, (_, n) => ({ id: id(n + 101), name: `Made-up dealer ${n + 1}`, gstin: null }));
  await page.route(/\/api\/parties\/find/, (route) => route.fulfill({ json: { items: parties, next: null } }));
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('/sales/invoices/new-items');
  const box = page.getByRole('combobox', { name: 'Customer', exact: true });
  const bar = page.locator('.kit-save-bar');
  await expect(bar).toBeVisible();
  // The box just above the bar, when the page is long enough to put it there, so the list has no room under it.
  await box.focus();
  await box.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().bottom - document.querySelector('.kit-save-bar')!.getBoundingClientRect().top + 8));
  await box.pressSequentially('made');
  const list = page.getByRole('listbox').filter({ visible: true });
  await expect(list.getByRole('option', { name: /^Made-up/ })).toHaveCount(12);
  const [l, b, s] = [(await list.boundingBox())!, (await box.boundingBox())!, (await bar.boundingBox())!];
  expect(l.y < b.y ? l.y + l.height <= b.y : l.y + l.height <= s.y, `the list ${l.y}+${l.height}, the box ${b.y}, the bar ${s.y}`).toBe(true);
  await expect(list.getByRole('option').first()).toBeInViewport({ ratio: 1 });
});

test('choosing an item does not mark the empty rate', async ({ page }) => {
  await page.goto('/sales/quotes/new');
  const option = page.getByRole('option', { name: /Made-up battery 12 ?MADE-UP-12$/ });
  // Text typed before the page is ready is lost, so type until the list answers.
  await expect(async () => {
    await page.getByRole('combobox', { name: 'Item' }).fill('made');
    await expect(option).toBeVisible({ timeout: 2000 });
  }).toPass();
  await option.click();
  const rate = page.getByRole('textbox', { name: 'Rate' });
  await expect(rate).toHaveValue('');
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
  // Next's route announcer is an alert of its own.
  const said = page.getByRole('alert').filter({ hasText: 'No GST rate' });
  await expect(said).toContainText(`Unrated part ${u}: No GST rate covers HSN ${hsn}`);
  await expect(said.getByRole('link', { name: 'Open GST rates' })).toHaveAttribute('href', '/admin/gst-rates');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

// Typing before React has the page is lost and is this spec's to work round; typing after it must never be.
for (const [path, label] of [['/sales/quotes/new', 'Item'], ['/sales/invoices/new-items', 'Customer']] as const) {
  test(`${path}: text typed once the page is live stays when the late answers come`, async ({ page }) => {
    const parties = [{ id: id(101), name: 'Made-up dealer 1', gstin: null }];
    await page.route(/\/api\/parties\/find/, (route) => route.fulfill({ json: { items: parties, next: null } }));
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    await page.route(/\/api\//, async (route) => { if (!route.request().url().includes('/api/stock/location')) await held; await route.fallback(); });
    await page.goto(path);
    const box = page.getByRole('combobox', { name: label, exact: true });
    await expect.poll(() => box.evaluate((e) => Object.keys(e).some((k) => k.startsWith('__reactProps')))).toBe(true);
    await box.pressSequentially('made');
    release();
    await expect(page.getByRole('listbox').filter({ visible: true }).getByRole('option', { name: /^Made-up/ }).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(box).toHaveValue('made');
  });
}
