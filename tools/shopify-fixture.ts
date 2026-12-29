// The set-up tools/shopify-{orders,payments,edits,refunds}.test.ts share: synthetic orders, their webhook deliveries, a mapped paid
// order, and the pools on the run's database. Each test file makes its own, so its state is its own.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { putGstRate } from '@radcore/lib-gst';
import { openFinancialYear } from '@radcore/lib-accounts';
import { percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { Settings, type Ctx, type Principal, type WebhookDelivery } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { releaseOnlineOrderNow, takeShopifyOrder, takeShopifyTransaction } from '@radcore/lib-sales';
import { addCategory, addItem, addPlace, listChannelItemsNow, mapChannelItemNow } from '@radcore/lib-stock';
import pg from 'pg';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

export const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// What the worker runs a Shopify job as (apps/worker's sales.shopify-order).
export const SHOP: Principal = { kind: 'system', name: 'shopify-orders', permissions: ['sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read'] };
/** The person who reviews held orders, and delivers and invoices them. */
export const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'sales',
  permissions: ['online_orders:review', 'integrations:manage', 'sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read', 'items:write', 'gst:write', 'cost:read', 'locations:write', 'company:write',
    'deliveries:read', 'deliveries:write', 'invoices:read', 'invoices:write'] };
const MONTH = '2026-11-15';
export const tag = () => randomBytes(5).toString('hex').toUpperCase();
export const fixture = (name: string) => readFileSync(new URL(`../packages/lib-integrations/fixtures/shopify/${name}`, import.meta.url), 'utf8');
const mobile = () => `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;

/** A fixture made one order of its own: its ids, its customer's phone and its variant. */
export const made = (name: string, o: { id?: string; variant?: string; sku?: string } = {}) => {
  const order = JSON.parse(fixture(name)) as { id: number | string; name: string; line_items: { variant_id: number | string; sku: string }[];
    customer: { phone: string }; shipping_address: { phone: string } };
  const phone = mobile();
  order.id = o.id ?? String(randomBytes(7).readUIntBE(0, 6) * 1000 + randomBytes(2).readUInt16BE() % 1000);
  order.name = `#T${tag()}`;
  order.customer.phone = phone;
  order.shipping_address.phone = phone;
  const line = order.line_items[0];
  if (line !== undefined) {
    line.variant_id = o.variant ?? `7${String(randomBytes(7).readUIntBE(0, 6))}${String(randomBytes(1).readUInt8())}`;
    line.sku = o.sku ?? `SYN-${tag()}`;
  }
  return { body: JSON.stringify(order), label: order.name, id: String(order.id), variant: String(line?.variant_id), sku: String(line?.sku), phone };
};

/** The fixture's transaction, for this order and under its own id. */
export const paid = (orderId: string, o: { kind?: string; status?: string; id?: string; currency?: string; amount?: string } = {}) => {
  const t = JSON.parse(fixture('order-transactions-create.paid.json')) as Record<string, unknown>;
  t['id'] = o.id ?? String(randomBytes(6).readUIntBE(0, 6));
  t['order_id'] = orderId;
  if (o.kind !== undefined) t['kind'] = o.kind;
  if (o.status !== undefined) t['status'] = o.status;
  if (o.currency !== undefined) t['currency'] = o.currency;
  if (o.amount !== undefined) t['amount'] = o.amount;
  return JSON.stringify(t);
};

export function shopifyHarness(url: string | undefined, superUrl: string | undefined) {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const state = { item: '', list: '', place: '' };
  // `as` runs only after beforeAll, so the list is set by then.
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(),
    (ctx) => fn({ ...ctx, settings: new Settings([{ key: 'sales.default_price_list', value: state.list }]) }));
  async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  const stored = async (source: string, payload: string): Promise<WebhookDelivery> => {
    const deliveryId = randomUUID();
    const [row] = await sql<{ id: string }>(`insert into radcore.webhook_deliveries (source, delivery_id, body_sha256, payload)
      values ($1, $2, $3, $4) returning id`, [source, deliveryId, createHash('sha256').update(`${deliveryId}${payload}`).digest('hex'), payload]);
    return { id: row?.id ?? '', source, deliveryId, payload };
  };
  const create = async (body: string) => as(SHOP, async (ctx) => takeShopifyOrder(ctx, await stored('POST /hooks/shopify/orders-create', body)));
  const row = async (id: string) => (await sql<{ id: string; status: string; order_id: string | null; hold_reasons: { code: string }[] }>(
    "select id, status, order_id, hold_reasons from radcore.channel_orders where external_id = $1", [id]))[0];
  const mapVariant = async (variant: string) => {
    const [item] = await sql<{ id: string }>('select id from radcore.channel_items where external_id = $1', [variant]);
    await as(STAFF, (ctx) => mapChannelItemNow(ctx, { id: item?.id ?? '', itemId: state.item }));
  };
  const pay = async (body: string) => as(SHOP, async (ctx) => takeShopifyTransaction(ctx, await stored('POST /hooks/shopify/order-transactions-create', body)));
  /** A mapped, paid order taken at once, with its stock in place, and the order it made. */
  const taken = async () => {
    const o = made('orders-create.paid.json');
    await as(STAFF, async (ctx) => { await listChannelItemsNow(ctx); });
    await create(o.body);
    await mapVariant(o.variant);
    const [held] = await sql<{ id: string }>('select id from radcore.channel_orders where external_id = $1', [o.id]);
    await as(STAFF, async (ctx) => { await releaseOnlineOrderNow(ctx, { id: held?.id ?? '' }); });
    return { ...o, orderId: (await row(o.id))?.order_id ?? '' };
  };
  /** An item rated 18%, 50 of it in a store of its own, on a price list: for beforeAll. */
  const stockedItem = async () => {
    state.item = await as(STAFF, async (ctx) => {
      await openFinancialYear(ctx, MONTH);
      const { id: categoryId } = await addCategory(ctx, { name: `Shopify ${tag()}` });
      const hsn = `6506${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-01-01', rate: percentString().parse('18'), source: 'Notification 1/2017-CT(R)', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `H-${tag()}`, name: 'Helmet', categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false,
        purchasePrice: unitPriceString().parse('1') });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      state.place = placeId;
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: MONTH, ins: [{ itemId, locationId: placeId,
        qty: quantityString().parse('50'), rate: unitPriceString().parse('500'), batches: [{ batchNo: 'B1', qty: quantityString().parse('50') }] }] });
      return itemId;
    });
    state.list = await priceListFrom(su, '2025-01-01', { [state.item]: '1000' });
  };
  return { pool, su, db, state, as, sql, stored, create, row, mapVariant, pay, taken, stockedItem };
}
