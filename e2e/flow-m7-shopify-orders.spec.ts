// RAD-197 (M7-02; ADR-013 §3, §5): the own Shopify store's orders in, in a real browser. A synthetic order, signed with a
// test secret, is sent to the real hook; the worker's job makes a confirmed sales order or holds it. A held order (a test
// order, an unmapped variant) is mapped or released by a person on the screens, a cancel before its create makes no
// order, and the same body sent twice changes nothing. Synthetic fixtures and a secret made for the run: no real shop.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { request as playwrightRequest, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { createSecrets, storeSecret } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { SHOPIFY_SECRET } from './shopify-secret.ts';
import { openYearFor } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.use({ storageState: stateFor('admin'), expectedStatuses: [422] }); // the early release is refused

const R = randomUUID().slice(0, 6).toUpperCase();
const SECRET = SHOPIFY_SECRET;
const API = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 3101}`;
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const PHONE = `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../packages/lib-integrations/fixtures/shopify/${name}`, import.meta.url), 'utf8')) as Order;

type Order = { id: number | string; name: string; test: boolean; updated_at: string; cancelled_at: string | null; customer: { phone: string };
  shipping_address: { phone: string }; line_items: { variant_id: number | string; sku: string; title: string }[] };
const run = { itemSku: `E2E-SHOP-${R}`, itemName: `E2E shop helmet ${R}`, mappedSku: `E2E-MAP-${R}`, mappedName: `E2E shop mapped ${R}` };
let seeded: APIRequestContext;
let adminContext: BrowserContext;

/** A fixture made this run's own: ids, label, the customer's phone, and the variant (named by SKU `sku` and title). */
function made(name: string, sku: string, o: { test?: boolean } = {}): Order {
  const order = fixture(name);
  const n = randomBytes(5).toString('hex').toUpperCase();
  order.id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  order.name = `#E2E${n}`;
  order.customer.phone = PHONE;
  order.shipping_address.phone = PHONE;
  if (o.test !== undefined) order.test = o.test;
  const line = order.line_items[0]!;
  line.variant_id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  line.sku = sku;
  line.title = `E2E variant ${n}`;
  return order;
}

/** Sends a body to a Shopify hook the way Shopify does: signed with the shop's secret over the exact bytes. */
async function hook(topic: 'orders-create' | 'orders-cancelled', order: Order, event = randomUUID()): Promise<void> {
  const body = JSON.stringify(order);
  const ctx = await playwrightRequest.newContext();
  try {
    const res = await ctx.post(`${API}/hooks/shopify/${topic}`, { data: body, headers: { 'content-type': 'application/json',
      'x-shopify-hmac-sha256': createHmac('sha256', SECRET).update(body).digest('base64'), 'x-shopify-event-id': event } });
    expect(res.status(), await res.text()).toBe(200);
  } finally {
    await ctx.dispose();
  }
}

type Listed = { items: { label: string | null; status: string; orderId: string | null; reasons: { code: string }[] }[] };
const listed = async (status: string): Promise<Listed['items']> => {
  const res = await seeded.get(`/api/sales/online-orders?input=${enc({ status })}`);
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as Listed).items;
};
/** The worker takes a delivery from the queue; wait for the order's row to show under `status`. */
const inStatus = (label: string, status: string) => expect.poll(async () => (await listed(status)).filter((i) => i.label === label).length, { timeout: 60_000 }).toBe(1);

async function send<T>(method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const res = await seeded[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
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
  for (const [sku, name] of [[run.itemSku, run.itemName], [run.mappedSku, run.mappedName]] as const) {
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
});
// The context a spec makes in beforeAll is closed here, or a later spec in the same worker finds it dead.
test.afterAll(async () => { await adminContext?.close(); });

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

test('a signed order for an unmapped variant is held, then mapped on the item screen and released into a confirmed order', async ({ page }) => {
  const order = made('orders-create.paid.json', run.itemSku);
  await hook('orders-create', order);
  await inStatus(order.name, 'held');
  await page.goto('/sales/online-orders');
  await expect(page.getByRole('heading', { level: 1, name: 'Online orders' })).toBeVisible();
  await expect(row(page, order.name)).toContainText('Not mapped to an item yet');
  // Released too early, it is refused, and the dialog says why.
  await row(page, order.name).getByRole('button', { name: 'Release' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Release', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('It can’t be released yet');
  await page.getByRole('dialog').getByRole('button', { name: 'Keep it' }).click();
  await expectAccessible(page);
  // Mapped by a person: the SKU match is proposed, never taken (RC-141).
  await page.goto('/stock/online-items');
  const variant = row(page, order.line_items[0]!.title);
  await expect(variant).toContainText('Not mapped');
  await variant.getByRole('button', { name: `Use ${run.itemName}` }).click();
  await expect(variant).toContainText(run.itemName);
  await expectAccessible(page);
  await page.goto('/sales/online-orders');
  await row(page, order.name).getByRole('button', { name: 'Release' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Release', exact: true }).click();
  await expect(row(page, order.name)).toBeHidden();
  await inStatus(order.name, 'taken');
  expect((await listed('taken')).find((i) => i.label === order.name)?.orderId).not.toBeNull();
});

test('a signed order for a mapped variant becomes a confirmed order with no human step, once however often it is sent', async () => {
  const order = made('orders-create.paid.json', run.mappedSku);
  const event = randomUUID();
  await hook('orders-create', order);
  // Map this order's variant, then send a second order of it: it needs no one.
  await expect.poll(async () => (await listed('held')).filter((i) => i.label === order.name).length, { timeout: 60_000 }).toBe(1);
  const items = (await (await seeded.get(`/api/stock/channel-items?input=${enc({})}`)).json()) as { items: { id: string; externalId: string; proposal: { id: string } | null }[] };
  const channelItem = items.items.find((i) => i.externalId === String(order.line_items[0]!.variant_id));
  expect(channelItem?.proposal).not.toBeNull();
  await send('put', `/stock/channel-items/${channelItem!.id}`, { id: channelItem!.id, itemId: channelItem!.proposal!.id });
  const second = { ...made('orders-create.paid.json', run.mappedSku) };
  second.line_items[0]!.variant_id = order.line_items[0]!.variant_id;
  await hook('orders-create', second, event);
  await inStatus(second.name, 'taken');
  // The same delivery again, and the same body under a new delivery id: nothing more is made.
  await hook('orders-create', second, event);
  await hook('orders-create', second);
  await new Promise((r) => setTimeout(r, 3000));
  expect((await listed('taken')).filter((i) => i.label === second.name)).toHaveLength(1);
});

test('a test order is held, and a person releases it', async ({ page }) => {
  const order = made('orders-create.test.json', run.mappedSku, { test: true });
  // The variant this spec mapped to its own item: other Shopify specs share the database and map variants of their own.
  order.line_items[0]!.variant_id = (await (await seeded.get(`/api/stock/channel-items?input=${enc({})}`)).json() as { items: { externalId: string; item: { sku: string } | null }[] })
    .items.find((i) => i.item?.sku === run.mappedSku)!.externalId;
  await hook('orders-create', order);
  await inStatus(order.name, 'held');
  await page.goto('/sales/online-orders');
  await expect(row(page, order.name)).toContainText('test order');
  await row(page, order.name).getByRole('button', { name: 'Release' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Release', exact: true }).click();
  await expect(row(page, order.name)).toBeHidden();
  await inStatus(order.name, 'taken');
});

test('a cancel before its create makes no order', async ({ page }) => {
  const order = made('orders-create.paid.json', run.mappedSku);
  const cancelled = { ...order, updated_at: '2099-01-01T00:00:00+05:30', cancelled_at: '2099-01-01T00:00:00+05:30' };
  await hook('orders-cancelled', cancelled);
  await hook('orders-create', order);
  await inStatus(order.name, 'cancelled');
  expect((await listed('held')).some((i) => i.label === order.name)).toBe(false);
  expect((await listed('taken')).some((i) => i.label === order.name)).toBe(false);
  await page.goto('/sales/online-orders');
  await page.getByLabel('Show').selectOption('Cancelled');
  await expect(row(page, order.name)).toBeVisible();
});
