// The set-up the flow-m7-shopify-{orders,payments,edits,refunds} specs share. Playwright may run several specs in one worker, which
// loads this file once: so anything of one run (its suffix, its buyer's phone) is made in the spec and passed in.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as playwrightRequest, type APIRequestContext, type Browser } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect } from './fixtures.ts';
import { stateFor } from './people.ts';
import { storeTestSecret } from './outside.ts';
import { SHOPIFY_SECRET } from './shopify-secret.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const API = `http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 3101}`;
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
export const newPhone = () => `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
const fixtureText = (name: string) => readFileSync(new URL(`../packages/lib-integrations/fixtures/shopify/${name}`, import.meta.url), 'utf8');
export const fixture = (name: string) => JSON.parse(fixtureText(name)) as Record<string, unknown> & Order;

export type Order = { id: number | string; name: string; customer: { phone: string }; shipping_address: { phone: string };
  line_items: { variant_id: number | string; sku: string; title: string }[] };

/** An order of this run's own: a fresh id and label, the customer's phone, and the variant (named by the item's SKU). */
export function made(sku: string, phone: string): Order {
  const order = fixture('orders-create.paid.json');
  order.id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  order.name = `#E2E${randomBytes(5).toString('hex').toUpperCase()}`;
  order.customer.phone = phone;
  order.shipping_address.phone = phone;
  const line = order.line_items[0]!;
  line.variant_id = `${Date.now()}${randomBytes(2).readUInt16BE()}`;
  line.sku = sku;
  line.title = `E2E variant ${randomBytes(3).toString('hex')}`;
  return order;
}

/** Sends a body to a Shopify hook the way Shopify does: signed with the shop's secret over the exact bytes. */
export async function hook(topic: 'orders-create' | 'orders-cancelled' | 'orders-updated' | 'order-transactions-create' | 'refunds-create', payload: unknown, event = randomUUID()): Promise<void> {
  const body = JSON.stringify(payload);
  const ctx = await playwrightRequest.newContext();
  try {
    const res = await ctx.post(`${API}/hooks/shopify/${topic}`, { data: body, headers: { 'content-type': 'application/json',
      'x-shopify-hmac-sha256': createHmac('sha256', SHOPIFY_SECRET).update(body).digest('base64'), 'x-shopify-event-id': event } });
    expect(res.status(), await res.text()).toBe(200);
  } finally {
    await ctx.dispose();
  }
}

/** The app's API as the signed-in admin; `seeded` is read at each call, since beforeAll sets it. */
export function caller(seeded: () => APIRequestContext) {
  async function send<T>(method: 'post' | 'put', path: string, data: unknown): Promise<T> {
    const res = await seeded()[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
    expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
    return (await res.json()) as T;
  }
  async function get<T>(path: string, input: unknown): Promise<T> {
    const res = await seeded().get(`/api${path}?input=${enc(input)}`);
    expect(res.status(), `get ${path}: ${await res.text()}`).toBe(200);
    return (await res.json()) as T;
  }
  return { send, get };
}

/** The shop as each journey needs it: its secret, a rated item per `goods` entry, and a buyer (by `phone`) on an approved price list. */
export async function seedShop(browser: Browser, baseURL: string, o: { run: string; phone: string; goods: (readonly [sku: string, name: string])[] }) {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL });
  const { send } = caller(() => admin.request);
  // The shop's secret, stored as `npm run secret:set` does (the owner login, the app's own keys from .env).
  await storeTestSecret('sales.shopify_webhook_secret', SHOPIFY_SECRET);
  await openYearFor(indiaDate(new Date()));
  const hsn = `6506${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E shop ${o.run}` });
  const { units } = (await (await admin.request.get(`/api/units-of-measure?input=${enc({})}`)).json()) as { units: { code: string }[] };
  const items = [] as string[];
  for (const [sku, name] of o.goods) {
    items.push((await send<{ id: string }>('post', '/items', { sku, name, categoryId, hsn, unit: units[0]!.code, barcode: null, serialised: false,
      hasChassis: false, purchasePrice: '1' })).id);
  }
  // The customer is one we already have, found by phone (RC-139). Her price list (the shop's price, net of GST) is the one
  // the order's check judges its discount by, set the way the app sets one: drafted, approved by a second person.
  const party = await send<{ id: string }>('post', '/parties', { name: `E2E shop buyer ${o.run}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: o.phone, email: null, addressLine1: '1 Synthetic Lane', addressLine2: null, city: 'Pune', pincode: '411001' });
  const list = await send<{ id: string; draftId: string }>('post', '/price-lists', { name: `E2E shop list ${o.run}`, taxInclusive: false });
  await send('put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: items.map((itemId) => ({ itemId, rate: '1000.00' })) });
  await send('post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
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
  return { admin, items, partyId: party.id };
}

/** 20 of the item to deliver the order from: received through the real engine into a store of this run's own. */
export async function seedStock(admin: APIRequestContext, code: string, run: string, itemId: string) {
  const place = (await caller(() => admin).send<{ id: string }>('post', '/stock/locations', { code, name: `E2E shop store ${run}`, kind: 'stores', partyId: null })).id;
  const batch = (await receiveStock([{ itemId, qty: '20', rate: '500' }], place, indiaDate(new Date())))[itemId]!;
  return { place, batch };
}
