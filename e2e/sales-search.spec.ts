// RAD-257: a sales list's search looks over the whole list, not the rows on screen. One party's delivery sits behind 51
// newer ones, past the first page of 50; searching its name brings it up.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const OLD = `Search old dealer ${u}`;
const NEW = `Search new dealer ${u}`;

async function api<T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await request.get(`/api${path}`) : await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  // A person of its own: over a hundred quick calls would use up the shared admin's limit while other journeys run.
  const r = await apiSignIn(baseURL!, (await seedPerson('admin')).email);
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const o = owner.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Search goods ${u}` });
    const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `SS-${u}`, name: `Search charger ${u}`, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
    const { id: placeId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `SRCH-${u}`, name: `Search store ${u}`, kind: 'store' });
    const batchId = (await receiveStock([{ itemId, qty: '60', rate: '100' }], placeId, today))[itemId]!;
    const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Search list ${u}`, taxInclusive: false });
    await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '200' }] });
    await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
    const pending = await api<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${q({ filter: {}, limit: 100 })}`);
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = await api<{ versionHash: string }>(o, 'get', `/approvals/price-list/${request}?input=${q({ id: request })}`);
    await api(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });

    /** A dealer with a confirmed order for `qty`, and `drafts` draft deliveries of one each against it. */
    const deliveries = async (name: string, qty: number) => {
      const { id: partyId } = await api<{ id: string }>(r, 'post', '/parties', { name, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' });
      await api(r, 'put', `/parties/${partyId}/credit`, { id: partyId, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
      await api(o, 'put', `/sales/party-price-lists/${partyId}`, { partyId, priceListId: list.id, reason: 'E2E: price list' });
      const { id: orderId } = await api<{ id: string }>(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null,
        lines: [{ itemId, qty: String(qty), rate: '200', discountPercent: '0' }] });
      await api(r, 'post', `/sales/orders/${orderId}/confirm`, { id: orderId });
      const { lines } = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${orderId}?input=${q({ id: orderId })}`);
      // A draft quotation too, for the menu-link test below.
      await api(r, 'post', '/sales/quotes', { partyId, businessDate: today, validUntil: null, notes: null,
        lines: [{ itemId, qty: '1', rate: '200', discountPercent: '0' }] });
      for (let n = 0; n < qty; n += 1) {
        await api(r, 'post', '/sales/deliveries', { orderId, locationId: placeId, businessDate: today, notes: null,
          lines: [{ orderLineId: lines[0]!.id, qty: '1', batches: [{ batchId, qty: '1' }], serials: [] }] });
      }
    };
    await deliveries(OLD, 1);
    await deliveries(NEW, 51);
  } finally {
    await r.dispose();
    await owner.close();
  }
});

test('a delivery past the first page is found by its party’s name', async ({ page }) => {
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
  await page.goto('/sales/deliveries');
  const table = page.getByRole('table');
  await expect(table.getByRole('cell', { name: NEW }).first()).toBeVisible();
  await expect(table.getByRole('cell', { name: OLD })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Search by number or party' }).fill(OLD);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(table.getByRole('cell', { name: OLD })).toHaveCount(1);
  await expect(table.getByRole('cell', { name: NEW })).toHaveCount(0);
  await expectAccessible(page);

  // The search holds with a status: its drafts show under Draft, none under Posted.
  const statuses = page.getByRole('group', { name: 'Status' });
  await statuses.getByRole('button', { name: /^Posted/ }).click();
  await expect(page.getByText('Nothing matches the search').first()).toBeVisible();
  await statuses.getByRole('button', { name: /^Draft/ }).click();
  await expect(table.getByRole('cell', { name: OLD })).toHaveCount(1);
  await expect(table.getByRole('cell', { name: NEW })).toHaveCount(0);

  // At 320 px: nothing sideways, and axe clean.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);

  // Cleared, the status stays and the newer drafts are back.
  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(table.getByRole('cell', { name: NEW }).first()).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search by number or party' })).toHaveValue('');

  // The phone's card rows still go when their group is folded.
  await page.screenshot({ path: new URL('./test-results/shots/filters-open-320.png', import.meta.url).pathname });
  await page.getByLabel('Group by').selectOption({ label: 'Customer' });
  await table.getByRole('button', { name: new RegExp(NEW) }).click();
  await expect(table.locator('tr[data-row]').first()).toBeHidden();
  await page.screenshot({ path: new URL('./test-results/shots/folded-320.png', import.meta.url).pathname });
});

test('the items view switch keeps the search', async ({ page }) => {
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
  await page.goto('/admin/items');
  const box = page.getByRole('searchbox', { name: 'Search by name, SKU or barcode' });
  await box.fill(`SS-${u}`);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  const view = page.getByRole('combobox').filter({ has: page.locator('option[value="cards"]') });
  // Choosing an option doesn't focus the box; a keyboard user's is focused, and a box drawn anew would lose it.
  await view.focus();
  await view.selectOption('cards');
  await expect(page.getByRole('link', { name: `Search charger ${u}` })).toBeVisible();
  await expect(box).toHaveValue(`SS-${u}`);
  await expect(view).toBeFocused();
  await page.screenshot({ path: new URL('./test-results/shots/items-pictures-1366.png', import.meta.url).pathname });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.screenshot({ path: new URL('./test-results/shots/items-pictures-320.png', import.meta.url).pathname });
  await page.setViewportSize({ width: 1366, height: 768 });
  await view.selectOption('list');
});

// A dashboard or Home link opens a list on one status; the menu's plain link to the same page then shows every status again.
test('the menu link shows every status again', async ({ page }) => {
  for (const [path, link, status] of [['/sales/deliveries', 'Deliveries', 'Cancelled'], ['/sales/quotes', 'Quotes', 'Declined']] as const) {
    await page.goto(`${path}?status=${status.toLowerCase()}`);
    const all = page.getByRole('button', { name: /^All\b/ });
    await expect(page.getByRole('button', { name: new RegExp(`^${status}`) })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('cell', { name: 'Draft', exact: true })).toHaveCount(0);
    await page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: link, exact: true }).click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('cell', { name: 'Draft', exact: true }).first()).toBeVisible();
  }
});
