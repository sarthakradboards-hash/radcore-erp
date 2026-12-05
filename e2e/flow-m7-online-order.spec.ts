// RAD-203 (M7-10; ADR-013 §9; plan flow 4): an online order, start to finish, in one journey. A signed Shopify order for a variant
// not yet mapped arrives by itself and is held; a person maps it and releases it into a confirmed order; the store's payment
// arrives; Stores delivers it and it is invoiced, and the invoice is paid; the stock comes off the one stock number; and the new
// number is pushed to the fake Shopify (the recording transport, RADCORE_FAKE_OUTSIDE). The books check ends the test.
// Synthetic fixtures, a secret and a token made for the run: no real shop.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test.describe.configure({ mode: 'serial', timeout: 300_000 });
test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const API = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 3101}`;
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const LOG = join(tmpdir(), `radcore-fake-outside-${process.env['E2E_API_PORT'] ?? '3101'}.log`);
const PHONE = `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
const LOCATION = '5566778811';
const VARIANT = String(randomBytes(6).readUIntBE(0, 6)); // short enough that the pushed JSON keeps every digit
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const SKU = `E2E-FLOW4-${R}`;
const STOCK = 20;

type Order = { id: number | string; name: string; customer: { phone: string }; shipping_address: { phone: string };
  line_items: { variant_id: number | string; sku: string; title: string; quantity: number }[] };
let seeded: APIRequestContext;
let adminContext: BrowserContext;
let place = '';
let batch = '';
let itemId = '';
let partyId = '';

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
/** A signed post to a Shopify hook, as Shopify sends it. */
async function hook(topic: 'orders-create' | 'order-transactions-create', payload: unknown): Promise<void> {
  const body = JSON.stringify(payload);
  const ctx = await playwrightRequest.newContext();
  try {
    const res = await ctx.post(`${API}/hooks/shopify/${topic}`, { data: body, headers: { 'content-type': 'application/json',
      'x-shopify-hmac-sha256': createHmac('sha256', SHOPIFY_SECRET).update(body).digest('base64'), 'x-shopify-event-id': randomUUID() } });
    expect(res.status(), await res.text()).toBe(200);
  } finally {
    await ctx.dispose();
  }
}
/** What the fake store was sent for this run's variant, in order: the quantities set. */
const pushed = (): number[] => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter((l) => l !== '') : [])
  .map((l) => JSON.parse(l) as { url: string; body: string | null })
  .filter((c) => c.url.endsWith('/inventory_levels/set.json') && c.body !== null)
  .map((c) => JSON.parse(c.body!) as { location_id: number; inventory_item_id: number; available: number })
  .filter((b) => String(b.inventory_item_id) === VARIANT && String(b.location_id) === LOCATION).map((b) => b.available);

test.beforeAll(async ({ browser, baseURL }) => {
  adminContext = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  seeded = adminContext.request;
  const env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
  const pool = new pg.Pool({ connectionString: SEED_URL, max: 1 });
  try {
    const db = createDatabase(pool);
    const secrets = createSecrets({ kmsKeyId: env['SECRETS_KMS_KEY_ID'] ?? null, localKey: env['SECRETS_LOCAL_KEY'] ?? null });
    const as = <T>(work: Parameters<typeof runInTransaction<T>>[4]) => runInTransaction(db, { readOnly: false, isolation: 'read committed' },
      { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work);
    await storeSecret(as, secrets, 'sales.shopify_webhook_secret', SHOPIFY_SECRET);
    await storeSecret(as, secrets, 'sales.shopify_admin_token', `shpat_${randomBytes(20).toString('hex')}`);
  } finally {
    await pool.end();
  }
  await openYearFor(today);
  const hsn = `6506${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E flow4 ${R}` });
  const { units } = await get<{ units: { code: string }[] }>('/units-of-measure', {});
  itemId = (await send<{ id: string }>('post', '/items', { sku: SKU, name: `E2E flow4 helmet ${R}`, categoryId, hsn, unit: units[0]!.code, barcode: null,
    serialised: false, hasChassis: false, purchasePrice: '1' })).id;
  // The customer is found by phone (RC-139); her price list is the one the order is judged by, approved by a second person.
  const party = await send<{ id: string }>('post', '/parties', { name: `E2E flow4 buyer ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: PHONE, email: null, addressLine1: '1 Synthetic Lane', addressLine2: null, city: 'Pune', pincode: '411001' });
  partyId = party.id;
  const list = await send<{ id: string; draftId: string }>('post', '/price-lists', { name: `E2E flow4 list ${R}`, taxInclusive: false });
  await send('put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId, rate: '1000.00' }] });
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
  place = (await send<{ id: string }>('post', '/stock/locations', { code: `EF${R}`, name: `E2E flow4 store ${R}`, kind: 'stores', partyId: null })).id;
  batch = (await receiveStock([{ itemId, qty: String(STOCK), rate: '500' }], place, today))[itemId]!;
});
// The context a spec makes in beforeAll is closed here, or a later spec in the same worker finds it dead.
test.afterAll(async () => { await adminContext?.close(); });

test('an online order is held, released, delivered, invoiced and paid online; its stock comes off and the new number goes to the store', async () => {
  // The store's push settings. The places are shared with other journeys: this place is added to theirs, not put in their stead.
  const { settings } = await get<{ settings: { key: string; value: unknown }[] }>('/settings', {});
  const others = String(settings.find((s) => s.key === 'stock.shopify_places')?.value ?? '').split(',').filter((p) => p !== '');
  for (const [key, value] of [['sales.shopify_shop_domain', 'e2e-shop.myshopify.com'], ['stock.shopify_location_id', LOCATION], ['stock.shopify_places', [...others, place].join(',')]] as const) {
    await send('put', `/settings/${key}`, { key, value, reason: 'E2E: the online order journey' });
  }

  // 1. A signed order for a variant nobody has mapped arrives by itself, and is held (never guessed).
  const order = JSON.parse(readFileSync(new URL('../packages/lib-integrations/fixtures/shopify/orders-create.paid.json', import.meta.url), 'utf8')) as Order;
  order.id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  order.name = `#E2E${randomBytes(5).toString('hex').toUpperCase()}`;
  order.customer.phone = PHONE;
  order.shipping_address.phone = PHONE;
  const line = order.line_items[0]!;
  Object.assign(line, { variant_id: VARIANT, sku: SKU, title: `E2E flow4 variant ${R}` });
  const qty = line.quantity;
  await hook('orders-create', order);
  type Listed = { items: { id: string; label: string | null; orderId: string | null }[] };
  const inStatus = async (status: string) => (await get<Listed>('/sales/online-orders', { status })).items.filter((i) => i.label === order.name);
  await expect.poll(async () => (await inStatus('held')).length, { timeout: 60_000 }).toBe(1);

  // 2. A person maps the variant to the item (the SKU is proposed, never taken) and releases the order into a confirmed one.
  const channel = (await get<{ items: { id: string; externalId: string; proposal: { id: string } | null }[] }>('/stock/channel-items', {})).items.find((i) => i.externalId === VARIANT)!;
  expect(channel.proposal?.id).toBe(itemId);
  await send('put', `/stock/channel-items/${channel.id}`, { id: channel.id, itemId });
  const [held] = await inStatus('held');
  const { orderId } = await send<{ orderId: string }>('post', `/sales/online-orders/${held!.id}/release`, { id: held!.id });
  expect((await inStatus('taken'))[0]?.orderId).toBe(orderId);

  // 3. The store's payment arrives: one receipt in Shopify settlements.
  const gross = '2360.00';
  await hook('order-transactions-create', { id: `${Date.now()}${randomBytes(2).readUInt16BE()}`, order_id: order.id, kind: 'sale', gateway: 'synthetic-gateway',
    status: 'success', amount: gross, currency: 'INR', test: false });
  const receipts = () => get<{ items: { id: string; amount: string; status: string }[] }>('/payments', { filter: { partyId, kind: 'receipt' }, limit: 50 });
  await expect.poll(async () => (await receipts()).items.length, { timeout: 60_000 }).toBe(1);
  const [receipt] = (await receipts()).items;
  expect(receipt).toMatchObject({ amount: gross, status: 'posted' });

  // 4. Stores delivers it from the stock held, and it is invoiced; the receipt pays the invoice.
  const placed = await get<{ lines: { id: string; qty: string }[] }>(`/sales/orders/${orderId}`, { id: orderId });
  const delivery = await send<{ id: string }>('post', '/sales/deliveries', { orderId, locationId: place, businessDate: today, notes: null,
    lines: placed.lines.map((l) => ({ orderLineId: l.id, qty: l.qty, batches: [{ batchId: batch, qty: l.qty }], serials: [] })) });
  await send('post', `/sales/deliveries/${delivery.id}/post`, { id: delivery.id });
  const delivered = await get<{ lines: { id: string; qty: string }[] }>(`/sales/deliveries/${delivery.id}`, { id: delivery.id });
  const invoice = await send<{ id: string }>('post', '/sales/invoices', { partyId, businessDate: today, notes: null, shipTo: null,
    lines: delivered.lines.map((l) => ({ deliveryLineId: l.id, qty: l.qty })) });
  await send('post', `/sales/invoices/${invoice.id}/post`, { id: invoice.id });
  const statement = await get<{ openBills: { id: string }[] }>(`/parties/${partyId}/statement`, { id: partyId, from: today, to: today });
  expect(statement.openBills.some((b) => b.id === invoice.id)).toBe(false);
  expect(await get(`/payments/${receipt!.id}`, { id: receipt!.id })).toMatchObject({ allocated: gross, left: '0.00' });

  // 5. The stock came off the one stock number, and the store was told the new number.
  const left = STOCK - qty;
  expect(Number((await get<{ position: string }>('/stock/on-hand', { itemId, locationId: place, limit: 5 })).position)).toBe(left);
  await expect.poll(() => pushed().at(-1), { timeout: 150_000, intervals: [2_000] }).toBe(left);
});
