// An agent's commission to a draft purchase bill (D-055; ADR-008 §7c): a paid scooter sale naming the agent, then
// "Make draft bill" lands on the bill and leaves nothing to bill. The sale is made through the API.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const AGENT = `AC agent ${u}`;
const CHASSIS = `MA9${u}2`;
const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function api<T>(request: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const res = await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `AC goods ${u}` });
    const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `AC-${u}`, name: `AC scooter ${u}`, categoryId, hsn: '9503',
      unit: 'NOS', barcode: null, serialised: true, hasChassis: true, purchasePrice: '30' });
    const { id: locationId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `AC-${u}`, name: `AC store ${u}`, kind: 'store' });
    const batches = await receiveStock([{ itemId, qty: '1', rate: '30', units: [{ serialNo: `S${CHASSIS}`, chassisNo: CHASSIS }] }], locationId, today);
    const list = await api<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `AC list ${u}`, taxInclusive: false });
    await api(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '5000.00' }] });
    await api(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
    const pending = (await (await owner.request.get(`/api/approvals/price-list?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] };
    const approval = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = (await (await owner.request.get(`/api/approvals/price-list/${approval}?input=${q({ id: approval })}`)).json()) as { versionHash: string };
    await api(owner.request, 'post', `/approvals/price-list/${approval}/decision`, { id: approval, decision: 'approve', versionHash });
    const party = (name: string, kind: 'customer' | 'supplier') => api<{ id: string }>(r, 'post', '/parties', { name, kinds: [kind], gstin: null,
      pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
    const buyer = await party(`AC buyer ${u}`, 'customer');
    const agent = await party(AGENT, 'supplier');
    await api(r, 'put', `/sales/party-price-lists/${buyer.id}`, { partyId: buyer.id, priceListId: list.id, reason: 'E2E: the buyer’s list' });
    await api(r, 'put', `/agents/${agent.id}`, { partyId: agent.id, basis: 'percent', figure: '10.00', active: true, version: null });
    await api(r, 'post', '/sales/quick-bills', { partyId: buyer.id, businessDate: today, locationId, notes: null, agentId: agent.id,
      lines: [{ itemId, qty: '1', rate: '5000.00', discountPercent: '0', batches: [{ batchId: batches[itemId], qty: '1' }], serials: [`S${CHASSIS}`] }],
      payments: [{ method: 'cash', amount: '5250.00' }] });
  } finally {
    await admin.close();
    await owner.close();
  }
});

test('an agent’s commission goes on a draft bill, and nothing is left to bill', async ({ page }) => {
  await page.goto('/accounts/agents');
  const row = page.getByRole('row').filter({ hasText: AGENT }).filter({ hasText: 'Make draft bill' });
  await expect(row).toContainText('₹500.00');
  await row.getByRole('button', { name: `Make draft bill for ${AGENT}` }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Agent’s bill number').fill(`AC-${u}`);
  await dialog.getByLabel('Agent’s bill date').fill(indiaDate(new Date()));
  await dialog.getByLabel('SAC code').fill('9961');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Make draft', exact: true }).click();
  await expect(page).toHaveURL(/\/purchases\/bills\/[0-9a-f-]{36}$/);

  await page.goto('/accounts/agents');
  // Due 500.00, on bills 500.00, left 0.
  const after = page.getByRole('row').filter({ hasText: AGENT }).filter({ hasText: 'Nothing left to bill' });
  await expect(after).toContainText('₹0.00');
});
