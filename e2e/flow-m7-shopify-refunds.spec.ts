// RAD-201 (M7-03; ADR-013 §8, D-21): a refund of an online order, in a real browser's session and the real worker. A synthetic
// order is released, delivered and invoiced; a signed refund then makes a credit-note draft whose refund is paid out of Shopify
// settlements, waiting for someone to approve it. Synthetic fixtures and a secret made for the run: no real shop.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { request as playwrightRequest, type APIRequestContext, type BrowserContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { createSecrets, storeSecret } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { SHOPIFY_SECRET } from './shopify-secret.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const SECRET = SHOPIFY_SECRET;
const API = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 3101}`;
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const PHONE = `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../packages/lib-integrations/fixtures/shopify/${name}`, import.meta.url), 'utf8')) as Record<string, unknown> & Order;

type Order = { id: number | string; name: string; customer: { phone: string }; shipping_address: { phone: string };
  line_items: { variant_id: number | string; sku: string; title: string }[] };
const run = { itemSku: `E2E-REF-${R}`, itemName: `E2E refund helmet ${R}` };
let seeded: APIRequestContext;
let adminContext: BrowserContext;
let place = '';
let batch = '';
let partyId = '';

/** An order of this run's own: a fresh id and label, the customer's phone, and the variant (named by the item's SKU). */
function made(): Order {
  const order = fixture('orders-create.paid.json');
  order.id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  order.name = `#E2E${randomBytes(5).toString('hex').toUpperCase()}`;
  order.customer.phone = PHONE;
  order.shipping_address.phone = PHONE;
  const line = order.line_items[0]!;
  line.variant_id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  line.sku = run.itemSku;
  line.title = `E2E variant ${randomBytes(3).toString('hex')}`;
  return order;
}

/** Sends a body to a Shopify hook the way Shopify does: signed with the shop's secret over the exact bytes. */
async function hook(topic: 'orders-create' | 'order-transactions-create' | 'refunds-create', payload: unknown): Promise<void> {
  const body = JSON.stringify(payload);
  const ctx = await playwrightRequest.newContext();
  try {
    const res = await ctx.post(`${API}/hooks/shopify/${topic}`, { data: body, headers: { 'content-type': 'application/json',
      'x-shopify-hmac-sha256': createHmac('sha256', SECRET).update(body).digest('base64'), 'x-shopify-event-id': randomUUID() } });
    expect(res.status(), await res.text()).toBe(200);
  } finally {
    await ctx.dispose();
  }
}

async function send<T>(method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const res = await seeded[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
async function get<T>(path: string, input: unknown): Promise<T> {
  const res = await seeded.get(`/api${path}?input=${enc(input)}`);
  expect(res.status(), `get ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  adminContext = admin;
  seeded = admin.request;
  // The shop's secret, stored as `npm run secret:set` does (the owner login, the app's own keys from .env).
  const env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
  const pool = new pg.Pool({ connectionString: SEED_URL, max: 1 });
  try {
    const db = createDatabase(pool);
    await storeSecret((work) => runInTransaction(db, { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work),
      createSecrets({ kmsKeyId: env['SECRETS_KMS_KEY_ID'] ?? null, localKey: env['SECRETS_LOCAL_KEY'] ?? null }), 'sales.shopify_webhook_secret', SECRET);
  } finally {
    await pool.end();
  }
  await openYearFor(indiaDate(new Date()));
  const hsn = `6506${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E shop ${R}` });
  const { units } = (await (await seeded.get(`/api/units-of-measure?input=${enc({})}`)).json()) as { units: { code: string }[] };
  const items = [] as string[];
  for (const [sku, name] of [[run.itemSku, run.itemName]] as const) {
    items.push((await send<{ id: string }>('post', '/items', { sku, name, categoryId, hsn, unit: units[0]!.code, barcode: null, serialised: false,
      hasChassis: false, purchasePrice: '1' })).id);
  }
  // The customer is one we already have, found by phone (RC-139). Her price list (the shop's price, net of GST) is the one
  // the order's check judges its discount by, set the way the app sets one: drafted, approved by a second person.
  const party = await send<{ id: string }>('post', '/parties', { name: `E2E shop buyer ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: PHONE, email: null, addressLine1: '1 Synthetic Lane', addressLine2: null, city: 'Pune', pincode: '411001' });
  const list = await send<{ id: string; draftId: string }>('post', '/price-lists', { name: `E2E shop list ${R}`, taxInclusive: false });
  await send('put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: items.map((itemId) => ({ itemId, rate: '1000.00' })) });
  await send('post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const call = async <T>(method: 'get' | 'post' | 'put', path: string, data?: unknown) => {
      const res = method === 'get' ? await owner.request.get(`/api${path}`) : await owner.request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
      expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    };
    const pending = await call<{ items: { id: string; recordId: string }[] }>('get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`);
    const mine = pending.items.find((p) => p.recordId === list.draftId)!;
    const one = await call<{ versionHash: string }>('get', `/approvals/price-list/${mine.id}?input=${enc({ id: mine.id })}`);
    await call('post', `/approvals/price-list/${mine.id}/decision`, { id: mine.id, decision: 'approve', versionHash: one.versionHash });
    await call('put', `/sales/party-price-lists/${party.id}`, { partyId: party.id, priceListId: list.id, reason: 'E2E: the shop buyer’s price list' });
  } finally {
    await owner.close();
  }
  // Stock to deliver the order from: received through the real engine into a store of this run's own.
  place = (await send<{ id: string }>('post', '/stock/locations', { code: `ER${R}`, name: `E2E shop store ${R}`, kind: 'stores', partyId: null })).id;
  batch = (await receiveStock([{ itemId: items[0]!, qty: '20', rate: '500' }], place, today))[items[0]!]!;
  partyId = party.id;
});
// The context a spec makes in beforeAll is closed here, or a later spec in the same worker finds it dead.
test.afterAll(async () => { await adminContext?.close(); });


test('a refund of a delivered, invoiced online order makes a credit-note draft paid out of Shopify settlements', async () => {
  const order = made();
  await hook('orders-create', order);
  type Held = { items: { id: string; label: string | null; orderId: string | null }[] };
  await expect.poll(async () => (await get<Held>('/sales/online-orders', { status: 'held' })).items.filter((i) => i.label === order.name).length, { timeout: 60_000 }).toBe(1);
  const channelItems = await get<{ items: { id: string; externalId: string; proposal: { id: string } | null }[] }>('/stock/channel-items', {});
  const channelItem = channelItems.items.find((i) => i.externalId === String(order.line_items[0]!.variant_id))!;
  await send('put', `/stock/channel-items/${channelItem.id}`, { id: channelItem.id, itemId: channelItem.proposal!.id });
  const held = (await get<Held>('/sales/online-orders', { status: 'held' })).items.find((i) => i.label === order.name)!;
  const released = await send<{ orderId: string }>('post', `/sales/online-orders/${held.id}/release`, { id: held.id });
  // Paid first, as a shop's order is, so the delivery isn't held for the customer's credit limit.
  await hook('order-transactions-create', { id: `${Date.now()}${randomBytes(2).readUInt16BE()}`, order_id: order.id, kind: 'sale', gateway: 'synthetic-gateway',
    status: 'success', amount: '2360.00', currency: 'INR', test: false });
  await expect.poll(async () => (await get<{ items: unknown[] }>('/payments', { filter: { partyId, kind: 'receipt' }, limit: 50 })).items.length, { timeout: 60_000 }).toBe(1);
  const placed = await get<{ lines: { id: string; qty: string }[] }>(`/sales/orders/${released.orderId}`, { id: released.orderId });
  const delivery = await send<{ id: string }>('post', '/sales/deliveries', { orderId: released.orderId, locationId: place, businessDate: today, notes: null,
    lines: placed.lines.map((l) => ({ orderLineId: l.id, qty: l.qty, batches: [{ batchId: batch, qty: l.qty }], serials: [] })) });
  await send('post', `/sales/deliveries/${delivery.id}/post`, { id: delivery.id });
  const delivered = await get<{ lines: { id: string; qty: string }[] }>(`/sales/deliveries/${delivery.id}`, { id: delivery.id });
  const invoice = await send<{ id: string }>('post', '/sales/invoices', { partyId, businessDate: today, notes: null, shipTo: null,
    lines: delivered.lines.map((l) => ({ deliveryLineId: l.id, qty: l.qty })) });
  await send('post', `/sales/invoices/${invoice.id}/post`, { id: invoice.id });
  // The store's refund of the one unit, sent twice: one draft.
  const refund = fixture('refunds-create.partial.json') as unknown as { id: number | string; order_id: number | string;
    refund_line_items: { line_item: { variant_id: number | string } }[] };
  refund.id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  refund.order_id = order.id;
  refund.refund_line_items[0]!.line_item.variant_id = order.line_items[0]!.variant_id;
  await hook('refunds-create', refund);
  await hook('refunds-create', { ...refund });
  const drafts = () => get<{ items: { id: string; status: string }[] }>('/sales/credit-notes', { filter: { invoiceId: invoice.id }, limit: 50 });
  await expect.poll(async () => (await drafts()).items.length, { timeout: 60_000 }).toBe(1);
  const [draft] = (await drafts()).items;
  expect(draft).toMatchObject({ status: 'draft' });
  const note = await get<{ total: string; refund: { amount: string } | null }>(`/sales/credit-notes/${draft!.id}`, { id: draft!.id });
  expect(note.total).toBe('1180.00');
  expect(note.refund).toMatchObject({ amount: '1180.00' });
});
