// A serial put right after the sale (D-068, RAD-278): asked for on the delivery's page, approved by someone else on the
// sales approvals page, and the delivery then carries the unit the customer really has.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore } from './more.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

// Asked by the stores, who may ask and not approve.
test.use({ storageState: stateFor('stores') });

const u = randomUUID().slice(0, 6).toUpperCase();
const ITEM = `Swap scooter ${u}`;
const [WRONG, RIGHT] = [`SWA${u}`, `SWB${u}`];
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const delivery = { id: '', number: '' };
// The setup's calls are this file's own person's: the shared admin's requests a minute are spent by every file (RC-194).
let setup: APIRequestContext;

async function api<T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await request.get(`/api${path}`) : await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

// An invoiced delivery of one scooter, with a second one still in the store.
test.beforeAll(async ({ browser, baseURL }) => {
  setup = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Swap setup ${u}` })).email);
  const r = setup;
  await openYearFor(today);
  await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Swap goods ${u}` });
  const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `SW-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS',
    barcode: null, serialised: true, hasChassis: true, purchasePrice: '30000' });
  const { id: locationId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `SW-${u}`, name: `Swap store ${u}`, kind: 'store' });
  const batchId = (await receiveStock([{ itemId, qty: '2', rate: '30000', units: [WRONG, RIGHT].map((s) => ({ serialNo: s, chassisNo: `C${s}` })) }],
    locationId, today))[itemId]!;
  const { id: partyId } = await api<{ id: string }>(r, 'post', '/parties', { name: `Swap dealer ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null,
    composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Estate`, addressLine2: null, city: 'Pune', pincode: '411001' });
  await api(r, 'put', `/parties/${partyId}/credit`, { id: partyId, creditDays: 30, creditLimit: '1000000.00', reason: 'E2E: terms' });
  const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `Swap list ${u}`, taxInclusive: false });
  await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '45000.00' }] });
  await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const o = owner.request;
    const pending = await api<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`);
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = await api<{ versionHash: string }>(o, 'get', `/approvals/price-list/${request}?input=${enc({ id: request })}`);
    await api(o, 'post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
    await api(o, 'put', `/sales/party-price-lists/${partyId}`, { partyId, priceListId: list.id, reason: 'E2E: price list' });
  } finally {
    await owner.close();
  }
  const order = await api<{ id: string }>(r, 'post', '/sales/orders', { partyId, businessDate: today, notes: null,
    lines: [{ itemId, qty: '1', rate: '45000.00', discountPercent: '0' }] });
  await api(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
  const { lines } = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
  delivery.id = (await api<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId, businessDate: today, notes: null,
    lines: [{ orderLineId: lines[0]!.id, qty: '1', batches: [{ batchId, qty: '1' }], serials: [WRONG] }] })).id;
  delivery.number = (await api<{ number: string }>(r, 'post', `/sales/deliveries/${delivery.id}/post`, { id: delivery.id })).number;
  const sent = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${delivery.id}?input=${enc({ id: delivery.id })}`);
  const invoice = await api<{ id: string }>(r, 'post', '/sales/invoices', { partyId, businessDate: today, notes: null, shipTo: null,
    lines: [{ deliveryLineId: sent.lines[0]!.id, qty: '1' }] });
  await api(r, 'post', `/sales/invoices/${invoice.id}/post`, { id: invoice.id });
});
test.afterAll(async () => { await setup?.dispose(); });

test('ask for the right serial, approve it as someone else, and the delivery carries it', async ({ page, browser, baseURL }) => {
  test.setTimeout(300_000);
  await page.goto(`/sales/deliveries/${delivery.id}`);
  await inMore(page, 'Correct a serial');
  const ask = page.getByRole('dialog', { name: 'Correct a serial' });
  await ask.getByLabel('Serial the sale shows').selectOption({ label: `${WRONG} (${ITEM})` });
  await ask.getByLabel('Serial the customer has').fill(RIGHT);
  await ask.getByLabel('Reason').fill('Wrong scooter picked at the counter');
  await ask.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('Sent for approval. Nothing has moved yet.')).toBeVisible();
  const corrections = page.getByRole('region', { name: 'Serial corrections' });
  await expect(corrections.getByRole('listitem')).toContainText([`${WRONG} → ${RIGHT}`]);
  await expect(corrections).toContainText('Waiting for approval');
  // The stores can't approve stock changes, so they get no link.
  await expect(corrections.getByRole('link')).toHaveCount(0);

  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const o = await owner.newPage();
    const theirs = o.getByRole('region', { name: 'Serial corrections' });
    await o.goto(`/sales/deliveries/${delivery.id}`);
    await expect(theirs.getByRole('link', { name: 'Decide in Sales approvals' })).toBeVisible();
    await o.goto('/sales/approvals');
    const row = o.getByRole('region', { name: 'Serial corrections' }).getByRole('row').filter({ hasText: delivery.number });
    await row.getByRole('button', { name: /^Review the delivery/ }).click();
    await expect(o.getByText(RIGHT, { exact: true })).toBeVisible();
    for (const width of [1280, 390, 360, 320]) for (const dark of [false, true]) {
      await o.setViewportSize({ width, height: 800 }); await o.evaluate((d) => { document.documentElement.dataset['theme'] = d ? 'dark' : 'light'; }, dark); await o.waitForTimeout(400);
      const wide = await o.evaluate(() => ({ page: document.documentElement.scrollWidth - document.documentElement.clientWidth, cut: [...document.querySelectorAll('#main button, #main a, #main dd, #main li')].filter((e) => e.checkVisibility() && (e.getBoundingClientRect().right > innerWidth + 1 || (e.matches('button') && e.scrollWidth > e.clientWidth + 1))).map((e) => (e.textContent ?? '').trim().slice(0, 50)) }));
      console.log(`O2705 ${test.info().project.name} review ${width} ${dark ? 'dark' : 'light'} => ${JSON.stringify(wide)}`);
      expect.soft(wide, `review at ${width}`).toEqual({ page: 0, cut: [] }); await expectAccessible(o);
      if (test.info().project.name === 'chromium') await o.screenshot({ path: `e2e/shots/o2705-${width}-${dark ? 'dark' : 'light'}.png`, fullPage: true });
    }
    await o.setViewportSize({ width: 1280, height: 800 });
    await o.getByRole('button', { name: 'Approve', exact: true }).click();
    await o.getByRole('dialog', { name: 'Correct this serial?' }).getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(o.getByText('Approved', { exact: true }).first()).toBeVisible();
    await expect(row).toHaveCount(0);
    await o.goto(`/sales/deliveries/${delivery.id}`);
    await expect(theirs).toContainText('Approved');
    await expect(theirs.getByRole('link')).toHaveCount(0);
  } finally {
    await owner.close();
  }

  // The page counts serials and doesn't list them: the correction window offers exactly the ones now on the delivery.
  await page.reload();
  await expect(corrections.getByRole('listitem')).toContainText(['Approved']);
  await inMore(page, 'Correct a serial');
  await expect(ask.getByLabel('Serial the sale shows').locator('option', { hasText: RIGHT })).toHaveCount(1);
  await expect(ask.getByLabel('Serial the sale shows').locator('option', { hasText: WRONG })).toHaveCount(0);
});
