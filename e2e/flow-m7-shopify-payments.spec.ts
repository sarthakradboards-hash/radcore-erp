// RAD-201 (M7-03; RC-138; ADR-013 §8): what an online order was paid, in a real browser's session and the real worker. A
// synthetic order, then a synthetic successful transaction for it, both signed with a test secret and sent to the real hooks. The
// money lands as a receipt in Shopify settlements; once the order is delivered and invoiced, the invoice is paid, so it is
// not chased as unpaid. Synthetic fixtures and a secret made for the run: no real shop.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { type APIRequestContext, type BrowserContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { caller, hook, made, newPhone, seedShop, seedStock } from './shopify-shop.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const PHONE = newPhone();
const today = indiaDate(new Date());
const run = { itemSku: `E2E-PAY-${R}`, itemName: `E2E pay helmet ${R}` };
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


test('a paid online order is received into Shopify settlements and, once invoiced, the invoice is paid', async () => {
  const order = made(run.itemSku, PHONE);
  await hook('orders-create', order);
  // Mapped by a person (its SKU is proposed, never taken), then released into a confirmed order.
  type Held = { items: { id: string; label: string | null; orderId: string | null }[] };
  await expect.poll(async () => (await get<Held>('/sales/online-orders', { status: 'held' })).items.filter((i) => i.label === order.name).length, { timeout: 60_000 }).toBe(1);
  const channelItems = await get<{ items: { id: string; externalId: string; proposal: { id: string } | null }[] }>('/stock/channel-items', {});
  const channelItem = channelItems.items.find((i) => i.externalId === String(order.line_items[0]!.variant_id))!;
  await send('put', `/stock/channel-items/${channelItem.id}`, { id: channelItem.id, itemId: channelItem.proposal!.id });
  const held = (await get<Held>('/sales/online-orders', { status: 'held' })).items.find((i) => i.label === order.name)!;
  const released = await send<{ orderId: string }>('post', `/sales/online-orders/${held.id}/release`, { id: held.id });
  // The store's successful payment, sent twice: one receipt.
  const transaction = { id: `${Date.now()}${randomBytes(2).readUInt16BE()}`, order_id: order.id, kind: 'sale', gateway: 'synthetic-gateway', status: 'success',
    amount: '2360.00', currency: 'INR', test: false };
  await hook('order-transactions-create', transaction);
  await hook('order-transactions-create', { ...transaction });
  const receipts = () => get<{ items: { id: string; amount: string; status: string }[] }>('/payments', { filter: { partyId, kind: 'receipt' }, limit: 50 });
  await expect.poll(async () => (await receipts()).items.length, { timeout: 60_000 }).toBe(1);
  const [receipt] = (await receipts()).items;
  expect(receipt).toMatchObject({ amount: '2360.00', status: 'posted' });
  // Delivered and invoiced: the invoice is paid by the receipt, with nothing left to chase.
  const placed = await get<{ lines: { id: string; qty: string }[] }>(`/sales/orders/${released.orderId}`, { id: released.orderId });
  const delivery = await send<{ id: string }>('post', '/sales/deliveries', { orderId: released.orderId, locationId: place, businessDate: today, notes: null,
    lines: placed.lines.map((l) => ({ orderLineId: l.id, qty: l.qty, batches: [{ batchId: batch, qty: l.qty }], serials: [] })) });
  await send('post', `/sales/deliveries/${delivery.id}/post`, { id: delivery.id });
  const delivered = await get<{ lines: { id: string; qty: string }[] }>(`/sales/deliveries/${delivery.id}`, { id: delivery.id });
  const invoice = await send<{ id: string }>('post', '/sales/invoices', { partyId, businessDate: today, notes: null, shipTo: null,
    lines: delivered.lines.map((l) => ({ deliveryLineId: l.id, qty: l.qty })) });
  await send('post', `/sales/invoices/${invoice.id}/post`, { id: invoice.id });
  const statement = await get<{ openBills: { id: string }[]; toCollect: { total?: string } }>(`/parties/${partyId}/statement`, { id: partyId, from: today, to: today });
  expect(statement.openBills.some((b) => b.id === invoice.id)).toBe(false);
  const used = await get<{ allocated: string; left: string }>(`/payments/${receipt!.id}`, { id: receipt!.id });
  expect(used).toMatchObject({ allocated: '2360.00', left: '0.00' });
});
