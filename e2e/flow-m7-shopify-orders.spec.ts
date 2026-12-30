// RAD-197 (M7-02; ADR-013 §3, §5): the own Shopify store's orders in, in a real browser. A synthetic order, signed with a
// test secret, is sent to the real hook; the worker's job makes a confirmed sales order or holds it. A held order (a test
// order, an unmapped variant) is mapped or released by a person on the screens, a cancel before its create makes no
// order, and the same body sent twice changes nothing. Synthetic fixtures and a secret made for the run: no real shop.
import { randomBytes, randomUUID } from 'node:crypto';
import { type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { caller, fixture, hook, newPhone, seedShop, type Order as Shared } from './shopify-shop.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.use({ storageState: stateFor('admin'), expectedStatuses: [422] }); // the early release is refused

const R = randomUUID().slice(0, 6).toUpperCase();
const PHONE = newPhone();
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
type Order = Shared & { test: boolean; updated_at: string; cancelled_at: string | null };
const run = { itemSku: `E2E-SHOP-${R}`, itemName: `E2E shop helmet ${R}`, mappedSku: `E2E-MAP-${R}`, mappedName: `E2E shop mapped ${R}` };
let seeded: APIRequestContext;
let adminContext: BrowserContext;

/** A fixture made this run's own: ids, label, the customer's phone, and the variant (named by SKU `sku` and title). */
function made(name: string, sku: string, o: { test?: boolean } = {}): Order {
  const order = fixture(name) as Order;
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

type Listed = { items: { label: string | null; status: string; orderId: string | null; reasons: { code: string }[] }[] };
const listed = async (status: string): Promise<Listed['items']> => {
  const res = await seeded.get(`/api/sales/online-orders?input=${enc({ status })}`);
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as Listed).items;
};
/** The worker takes a delivery from the queue; wait for the order's row to show under `status`. */
const inStatus = (label: string, status: string) => expect.poll(async () => (await listed(status)).filter((i) => i.label === label).length, { timeout: 60_000 }).toBe(1);

const { send } = caller(() => seeded);

test.beforeAll(async ({ browser, baseURL }) => {
  const shop = await seedShop(browser, baseURL!, { run: R, phone: PHONE, goods: [[run.itemSku, run.itemName], [run.mappedSku, run.mappedName]] });
  adminContext = shop.admin;
  seeded = shop.admin.request;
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
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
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
