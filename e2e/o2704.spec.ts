// A serial put right after the sale (D-068, RAD-278): asked for on the delivery's page, approved by someone else on the
// sales approvals page, and the delivery then carries the unit the customer really has.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

// Asked by the stores, who may ask and not approve.
test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const ITEM = `Swap scooter ${u}`;
const [WRONG, RIGHT] = [`SWA${u}`, `SWB${u}`];
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const AGENT = `Agent Deshpande ${u}`;
const s = { agentId: '', partyId: '', itemId: '', locationId: '', batchId: '' };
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
  s.agentId = (await api<{ id: string }>(r, 'post', '/parties', { name: AGENT, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
    addressLine1: `${u} Lane`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  await api(r, 'put', `/agents/${s.agentId}`, { partyId: s.agentId, basis: 'percent', figure: '2.5', active: true, version: null });
  Object.assign(s, { partyId, itemId, locationId, batchId });
});
test.afterAll(async () => { await setup?.dispose(); });

test('a sale names its agent, and the scooter earns them commission', async ({ page }) => {
  test.setTimeout(180_000); const r = setup, main = page.locator('#main');
  const order = await api<{ id: string }>(r, 'post', '/sales/orders', { partyId: s.partyId, businessDate: today, notes: null, lines: [{ itemId: s.itemId, qty: '1', rate: '45000.00', discountPercent: '0' }] });
  await page.goto(`/sales/orders/${order.id}/edit`);
  const box = main.getByLabel('Agent', { exact: true });
  await expect(box.locator('option').first()).toHaveText('No agent'); await box.selectOption({ label: AGENT });
  await main.getByRole('button', { name: /^Save/ }).first().click(); await page.waitForURL((x) => x.pathname === `/sales/orders/${order.id}`);
  await expect(main.getByText(AGENT).first()).toBeVisible();
  await api(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id });
  const { lines } = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
  const dn = (await api<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId: s.locationId, businessDate: today, notes: null, lines: [{ orderLineId: lines[0]!.id, qty: '1', batches: [{ batchId: s.batchId, qty: '1' }], serials: [WRONG] }] })).id;
  await api(r, 'post', `/sales/deliveries/${dn}/post`, { id: dn });
  const sent = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${dn}?input=${enc({ id: dn })}`);
  const invoice = await api<{ id: string }>(r, 'post', '/sales/invoices', { partyId: s.partyId, businessDate: today, notes: null, shipTo: null, lines: [{ deliveryLineId: sent.lines[0]!.id, qty: '1' }] });
  await page.goto(`/sales/invoices/${invoice.id}/edit`);
  await expect(main.getByLabel('Agent', { exact: true }), 'the draft takes its order’s agent').toHaveValue(s.agentId);
  const { number } = await api<{ number: string }>(r, 'post', `/sales/invoices/${invoice.id}/post`, { id: invoice.id });
  await page.goto(`/sales/invoices/${invoice.id}`); await main.getByRole('tab', { name: 'Other info' }).click(); await expect(main.getByText(AGENT).first()).toBeVisible();
  await page.goto('/accounts/agents');
  const table = main.getByRole('table', { name: new RegExp(AGENT) }), row = table.getByRole('row').filter({ hasText: number });
  await expect(row).toContainText('2.5%'); await expect(row).toContainText('1,125.00'); await expect(table).toContainText('1,125.00 in this month');
  await expectAccessible(page);
  console.log(`O2704 ${test.info().project.name} commission row => ${JSON.stringify(await row.innerText())}`);
  // Due once the customer has paid (#1281): not before, and in full.
  await expect(row).toContainText('Not yet'); await expect(table).toContainText('₹0.00 of it due');
  const money = (await api<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items.find((m) => !m.cash)!.id;
  const pay = async (amount: string) => {
    const p = await api<{ id: string }>(r, 'post', '/payments', { kind: 'receipt', partyId: s.partyId, businessDate: today, amount, accountId: money, reference: `E2E UTR ${u} ${amount}` });
    await api(r, 'post', `/payments/${p.id}/allocations`, { id: p.id, businessDate: today, lines: [{ documentTable: 'invoices', documentId: invoice.id, amount }] }); await page.reload();
  };
  await pay('47249.00'); await expect(row, 'a rupee short is not paid').toContainText('Not yet'); await expect(table).toContainText('₹0.00 of it due');
  await pay('1.00'); await expect(row).toContainText('Yes'); await expect(table).toContainText('₹1,125.00 of it due');
  // A second scooter, its invoice cancelled: what it earned is taken back.
  const so = (await api<{ id: string }>(r, 'post', '/sales/orders', { partyId: s.partyId, businessDate: today, notes: null, agentId: s.agentId, lines: [{ itemId: s.itemId, qty: '1', rate: '45000.00', discountPercent: '0' }] })).id;
  await api(r, 'post', `/sales/orders/${so}/confirm`, { id: so });
  const of = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${so}?input=${enc({ id: so })}`);
  const dc = (await api<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: so, locationId: s.locationId, businessDate: today, notes: null, lines: [{ orderLineId: of.lines[0]!.id, qty: '1', batches: [{ batchId: s.batchId, qty: '1' }], serials: [RIGHT] }] })).id;
  await api(r, 'post', `/sales/deliveries/${dc}/post`, { id: dc });
  const went = await api<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${dc}?input=${enc({ id: dc })}`);
  const two = (await api<{ id: string }>(r, 'post', '/sales/invoices', { partyId: s.partyId, businessDate: today, notes: null, shipTo: null, lines: [{ deliveryLineId: went.lines[0]!.id, qty: '1' }] })).id;
  const second = (await api<{ number: string }>(r, 'post', `/sales/invoices/${two}/post`, { id: two })).number;
  await page.reload(); await expect(table).toContainText('₹2,250.00 in this month, ₹1,125.00 of it due');
  await api(r, 'post', `/sales/invoices/${two}/cancel`, { id: two, businessDate: today, reason: 'E2E: raised twice' });
  await page.reload(); await expect(table).toContainText('₹1,125.00 in this month, ₹1,125.00 of it due');
  const gone = table.getByRole('row').filter({ hasText: second }); await expect(gone).toHaveCount(2); await expect(gone.nth(1)).toContainText('—');
  console.log(`O2704 ${test.info().project.name} table => ${JSON.stringify(await table.innerText())}`);
  await expectAccessible(page);
});
