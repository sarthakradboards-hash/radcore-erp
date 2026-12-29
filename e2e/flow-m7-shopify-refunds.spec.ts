// RAD-201 (M7-03; ADR-013 §8, D-21): a refund of an online order, in a real browser's session and the real worker. A synthetic
// order is released, delivered and invoiced; a signed refund then makes a credit-note draft whose refund is paid out of Shopify
// settlements, waiting for someone to approve it. Synthetic fixtures and a secret made for the run: no real shop.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { type APIRequestContext, type BrowserContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { caller, fixture, hook, made, newPhone, seedShop, seedStock } from './shopify-shop.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const PHONE = newPhone();
const today = indiaDate(new Date());
const run = { itemSku: `E2E-REF-${R}`, itemName: `E2E refund helmet ${R}` };
let seeded: APIRequestContext;
let adminContext: BrowserContext;
let place = '';
let batch = '';
let partyId = '';

const { send, get } = caller(() => seeded);

test.beforeAll(async ({ browser, baseURL }) => {
  const shop = await seedShop(browser, baseURL!, { run: R, phone: PHONE, goods: [[run.itemSku, run.itemName]] });
  adminContext = shop.admin;
  seeded = shop.admin.request;
  partyId = shop.partyId;
  ({ place, batch } = await seedStock(seeded, `ER${R}`, R, shop.items[0]!));
});
// The context a spec makes in beforeAll is closed here, or a later spec in the same worker finds it dead.
test.afterAll(async () => { await adminContext?.close(); });


test('a refund of a delivered, invoiced online order makes a credit-note draft paid out of Shopify settlements', async () => {
  const order = made(run.itemSku, PHONE);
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
