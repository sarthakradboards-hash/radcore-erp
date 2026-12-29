// RAD-201 (M7-03; ADR-013 §3, §8; D-21): an online order edited after it was made, with the real worker. A synthetic order, then a
// synthetic orders/updated for it, signed with a test secret and sent to the real hook. Before delivery the edit changes the
// order; once the goods have gone and the invoice is posted, the edit is held for a person and the order is left as it was.
// Synthetic fixtures and a secret made for the run: no real shop.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { type APIRequestContext, type BrowserContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { caller, fixture, hook, made, newPhone, seedShop, seedStock, type Order } from './shopify-shop.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const PHONE = newPhone();
const today = indiaDate(new Date());
const run = { itemSku: `E2E-EDIT-${R}`, itemName: `E2E edit helmet ${R}` };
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
  ({ place, batch } = await seedStock(seeded, `EP${R}`, R, shop.items[0]!));
});
// The context a spec makes in beforeAll is closed here, or a later spec in the same worker finds it dead.
test.afterAll(async () => { await adminContext?.close(); });


type Listed = { items: { id: string; label: string | null; orderId: string | null; reasons: { code: string }[] }[] };
const listed = (status: string) => get<Listed>('/sales/online-orders', { status }).then((r) => r.items);
let mapped = false;
/** A paid order taken as a confirmed sales order: the first one is mapped by a person and released, the rest need no one. */
async function takeOne(): Promise<{ order: Order; orderId: string }> {
  const order = made(run.itemSku, PHONE);
  if (mapped) order.line_items[0]!.variant_id = variantId;
  await hook('orders-create', order);
  if (!mapped) {
    await expect.poll(async () => (await listed('held')).filter((i) => i.label === order.name).length, { timeout: 60_000 }).toBe(1);
    const channelItems = await get<{ items: { id: string; externalId: string; proposal: { id: string } | null }[] }>('/stock/channel-items', {});
    const channelItem = channelItems.items.find((i) => i.externalId === String(order.line_items[0]!.variant_id))!;
    await send('put', `/stock/channel-items/${channelItem.id}`, { id: channelItem.id, itemId: channelItem.proposal!.id });
    const held = (await listed('held')).find((i) => i.label === order.name)!;
    await send('post', `/sales/online-orders/${held.id}/release`, { id: held.id });
    mapped = true;
    variantId = order.line_items[0]!.variant_id;
  }
  await expect.poll(async () => (await listed('taken')).filter((i) => i.label === order.name).length, { timeout: 60_000 }).toBe(1);
  return { order, orderId: (await listed('taken')).find((i) => i.label === order.name)!.orderId! };
}
let variantId: number | string = '';
/** The quantity edit, for this order: three, with the tax and total Shopify works out for three. */
const edited = (order: Order) => {
  const e = fixture('orders-updated.quantity.json');
  e.id = order.id;
  e.name = order.name;
  e.customer.phone = PHONE;
  e.shipping_address.phone = PHONE;
  e.line_items[0]!.variant_id = order.line_items[0]!.variant_id;
  e.line_items[0]!.sku = run.itemSku;
  return e;
};
const qtyOf = async (orderId: string) => (await get<{ lines: { qty: string }[] }>(`/sales/orders/${orderId}`, { id: orderId })).lines[0]!.qty;

test('an edit before delivery changes the order by itself, and an edit after the invoice is held, the order left as it was', async () => {
  const early = await takeOne();
  expect(await qtyOf(early.orderId)).toBe('2.000');
  await hook('orders-updated', edited(early.order));
  await expect.poll(() => qtyOf(early.orderId), { timeout: 60_000 }).toBe('3.000');
  expect((await listed('taken')).some((i) => i.label === early.order.name)).toBe(true);

  // A second order, paid, delivered and invoiced; Shopify then edits it.
  const late = await takeOne();
  await hook('order-transactions-create', { id: `${Date.now()}${randomBytes(2).readUInt16BE()}`, order_id: late.order.id, kind: 'sale', status: 'success', amount: '2360.00', currency: 'INR', test: false });
  await expect.poll(async () => (await get<{ items: unknown[] }>('/payments', { filter: { partyId, kind: 'receipt' }, limit: 50 })).items.length, { timeout: 60_000 }).toBe(1);
  const placed = await get<{ lines: { id: string; qty: string }[] }>(`/sales/orders/${late.orderId}`, { id: late.orderId });
  const delivery = await send<{ id: string }>('post', '/sales/deliveries', { orderId: late.orderId, locationId: place, businessDate: today, notes: null,
    lines: placed.lines.map((l) => ({ orderLineId: l.id, qty: l.qty, batches: [{ batchId: batch, qty: l.qty }], serials: [] })) });
  await send('post', `/sales/deliveries/${delivery.id}/post`, { id: delivery.id });
  const delivered = await get<{ lines: { id: string; qty: string }[] }>(`/sales/deliveries/${delivery.id}`, { id: delivery.id });
  const invoice = await send<{ id: string }>('post', '/sales/invoices', { partyId, businessDate: today, notes: null, shipTo: null,
    lines: delivered.lines.map((l) => ({ deliveryLineId: l.id, qty: l.qty })) });
  await send('post', `/sales/invoices/${invoice.id}/post`, { id: invoice.id });
  await hook('orders-updated', edited(late.order));
  await expect.poll(async () => (await listed('held')).find((i) => i.label === late.order.name)?.reasons.map((r) => r.code), { timeout: 60_000 }).toEqual(['edit_after_delivery']);
  expect(await qtyOf(late.orderId)).toBe('2.000');
});
