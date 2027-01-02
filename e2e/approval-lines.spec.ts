// RAD-277: Review on Approvals shows the lines being approved, with each reason at its line. An approver without cost:read
// sees that a line is below cost, never the cost; the list price shows only to one who may read prices.
import { randomUUID } from 'node:crypto';
import { request, type APIRequestContext, type Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

// The 500 is the failed read the test makes itself.
test.use({ expectedStatuses: [500] });

const R = randomUUID().slice(0, 6).toUpperCase();
const COST = '777.77';
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));

async function send<T>(api: APIRequestContext, path: string, data: unknown, method: 'post' | 'put' = 'post'): Promise<T> {
  const res = await api[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

async function review(page: Page) {
  await page.goto('/approvals');
  await page.getByRole('row').filter({ hasText: `Lines customer ${R}` }).getByRole('button', { name: /^Review/ }).click();
  const panel = page.locator('.approvals-panel');
  return { panel, lines: panel.getByRole('table', { name: 'Lines' }) };
}

test('an override shows its lines and reasons at 320 px, and only what the approver may see', async ({ page, baseURL }) => {
  await openYearFor(today);
  const grants = ['session:read', 'sales:read', 'sales:override'];
  await seedRole('appr_sales_blind', 'E2E overrides sales, no costs or prices', grants);
  await seedRole('appr_sales_prices', 'E2E overrides sales, sees prices', [...grants, 'prices:read']);
  // Approvers first: an account made after a request can't decide it.
  const state = async (role: string) => {
    const api = await apiSignIn(baseURL!, (await seedPerson(role)).email);
    const s = await api.storageState();
    await api.dispose();
    return s;
  };
  const blind = await state('appr_sales_blind');
  const prices = await state('appr_sales_prices');
  const maker = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Maker ${R}` })).email);
  const owner = await request.newContext({ baseURL: baseURL!, storageState: stateFor('owner'), extraHTTPHeaders: { origin: new URL(baseURL!).origin } });
  try {
    await send(maker, '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }, 'put');
    const { id: categoryId } = await send<{ id: string }>(maker, '/item-categories', { name: `Lines goods ${R}` });
    const { id: itemId } = await send<{ id: string }>(maker, '/items', { sku: `AL-${R}`, name: `Lines part ${R}`, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: COST });
    const party = await send<{ id: string }>(maker, '/parties', { name: `Lines customer ${R}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: '1 Road', addressLine2: null, city: 'Pune', pincode: '411001' });
    const list = await send<{ id: string; draftId: string }>(maker, '/price-lists', { name: `Lines list ${R}`, taxInclusive: false });
    await send(maker, `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '912.50' }] }, 'put');
    await send(maker, `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const pending = (await (await owner.get(`/api/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] };
    const asked = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = (await (await owner.get(`/api/approvals/price-list/${asked}?input=${enc({ id: asked })}`)).json()) as { versionHash: string };
    await send(owner, `/approvals/price-list/${asked}/decision`, { id: asked, decision: 'approve', versionHash });
    await send(owner, `/sales/party-price-lists/${party.id}`, { partyId: party.id, priceListId: list.id, reason: 'E2E: price list' }, 'put');
    const order = await send<{ id: string }>(maker, '/sales/orders', { partyId: party.id, businessDate: today, notes: null,
      lines: [{ itemId, qty: '3', rate: '100', discountPercent: '0' }] });
    await send(maker, `/sales/orders/${order.id}/override`, { id: order.id });
  } finally {
    await maker.dispose();
    await owner.dispose();
  }

  await page.setViewportSize({ width: 320, height: 800 });
  await changePerson(page, blind.cookies);
  // A read that fails is not a refusal: it says so and can be tried again.
  await page.route('**/api/sales/orders/*', (route) => route.fulfill({ status: 500, json: { code: 'internal', message: 'no' } }));
  const failed = await review(page);
  await expect(failed.panel.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 15_000 });
  await expect(failed.panel).not.toContainText('can’t see this document');
  // Lines not on screen are not approved (RAD-278); Reject stays.
  await expect(failed.panel.getByRole('button', { name: 'Reject' })).toBeVisible();
  await expect(failed.panel.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await page.unroute('**/api/sales/orders/*');
  await failed.panel.getByRole('button', { name: 'Try again' }).click();

  const line = failed.lines.getByRole('row').filter({ hasText: `Lines part ${R}` });
  await expect(line).toContainText('100.00');
  await expect(failed.panel.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await expect(line).toContainText('priced below the item’s cost');
  await expect(failed.panel).not.toContainText('777');
  await expect(failed.panel).not.toContainText('List price');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expectAccessible(page);

  await changePerson(page, prices.cookies);
  const seen = await review(page);
  await expect(seen.lines).toContainText('List price ₹912.50');
  await expect(seen.panel).not.toContainText('777');
});
