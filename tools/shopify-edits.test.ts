// RAD-201 (M7-03; ADR-013 §3, §5, §8; D-21) on a real PostgreSQL: an online order edited after it was made. Before any delivery the
// edit changes the order through its own checks; after the goods have gone it is held, the order left as it was; an older event is
// recorded and skipped. Set up like tools/shopify-payments.test.ts.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { putGstRate } from '@radcore/lib-gst';
import { openFinancialYear } from '@radcore/lib-accounts';
import { percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { Settings, type Ctx, type Principal, type WebhookDelivery } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addDelivery, getOrderById, postDeliveryNow, releaseOnlineOrderNow, takeShopifyOrder, takeShopifyTransaction, takeShopifyUpdate,
} from '@radcore/lib-sales';
import { addCategory, addItem, addPlace, listChannelItemsNow, mapChannelItemNow } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// What the worker runs a Shopify job as (apps/worker's sales.shopify-order), and a person who reviews held orders.
const SHOP: Principal = { kind: 'system', name: 'shopify-orders', permissions: ['sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read'] };
const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'sales',
  permissions: ['online_orders:review', 'integrations:manage', 'sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read', 'items:write', 'gst:write', 'cost:read', 'locations:write', 'company:write',
    'deliveries:read', 'deliveries:write', 'invoices:read', 'invoices:write'] };
const tag = () => randomBytes(5).toString('hex').toUpperCase();
const fixture = (name: string) => readFileSync(new URL(`../packages/lib-integrations/fixtures/shopify/${name}`, import.meta.url), 'utf8');
const mobile = () => `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the Shopify payment tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('Shopify edits', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  // state is declared below; `as` runs only after beforeAll.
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
  const state = { item: '', list: '', place: '' };

  /** A fixture made one order of its own: its ids, its customer's phone and its variant. */
  const made = (name: string, o: { id?: string; variant?: string; sku?: string } = {}) => {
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
  const MONTH = '2026-11-15';
  /** An update fixture made this order's own: its id, label, phones and variant. */
  const updated = (name: string, o: { id: string; label: string; phone: string; variant: string; sku: string }, change: (e: Record<string, unknown>) => void = () => undefined) => {
    const e = JSON.parse(fixture(name)) as Record<string, unknown> & { customer: { phone: string }; shipping_address: { phone: string };
      line_items: { variant_id: string; sku: string }[] };
    e['id'] = o.id;
    e['name'] = o.label;
    e.customer.phone = o.phone;
    e.shipping_address.phone = o.phone;
    e.line_items[0]!.variant_id = o.variant;
    e.line_items[0]!.sku = o.sku;
    change(e);
    return JSON.stringify(e);
  };
  const update = async (body: string) => as(SHOP, async (ctx) => takeShopifyUpdate(ctx, await stored('POST /hooks/shopify/orders-updated', body)));
  const events = (id: string) => sql<{ topic: string; outcome: string }>(`select e.topic, e.outcome from radcore.channel_order_events e
    join radcore.channel_orders c on c.id = e.channel_order_id where c.external_id = $1 order by e.created_at, e.id`, [id]);
  /** A mapped paid order taken at once, and the sales order it made. */
  const taken = async () => {
    const o = made('orders-create.paid.json');
    await as(STAFF, async (ctx) => { await listChannelItemsNow(ctx); });
    await create(o.body);
    await mapVariant(o.variant);
    const [held] = await sql<{ id: string }>('select id from radcore.channel_orders where external_id = $1', [o.id]);
    await as(STAFF, async (ctx) => { await releaseOnlineOrderNow(ctx, { id: held?.id ?? '' }); });
    return { ...o, orderId: (await row(o.id))?.order_id ?? '' };
  };
  const orderNow = (orderId: string) => as(STAFF, (ctx) => getOrderById(ctx, { id: orderId }));

  beforeAll(async () => {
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
  });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  it('applies a quantity edit before delivery through the order\'s own checks, and an address edit without touching the lines', async () => {
    const o = await taken();
    const before = await orderNow(o.orderId);
    expect(before.lines[0]?.qty).toBe('2.000');
    await update(updated('orders-updated.quantity.json', o));
    const after = await orderNow(o.orderId);
    expect([after.lines[0]?.qty, after.amounts.total, after.status]).toEqual(['3.000', '3540.00', 'confirmed']);
    expect((await row(o.id))?.status).toBe('taken');
    await update(updated('orders-updated.address.json', o, (e) => { e['updated_at'] = '2026-12-05T12:00:00+05:30'; (e['line_items'] as { quantity: number; tax_lines: { price: string }[] }[])[0]!.quantity = 3;
      (e['line_items'] as { tax_lines: { price: string }[] }[])[0]!.tax_lines[0]!.price = '540.00'; e['total_price'] = '3540.00'; }));
    const [ship] = await sql<{ ship_to_address: string }>('select ship_to_address from radcore.sales_orders where id = $1', [o.orderId]);
    expect(ship?.ship_to_address).toContain('99 Changed Road');
    expect((await orderNow(o.orderId)).lines.map((l) => l.id)).toEqual(after.lines.map((l) => l.id));
    expect((await events(o.id)).map((e) => e.outcome)).toEqual(['held', 'applied', 'applied']);
  });

  it('keeps a person’s sections and notes through an edit that sends none (RAD-228)', async () => {
    const o = await taken();
    await sql(`insert into radcore.sales_order_texts (order_id, after_line, seq, kind, text) values ($1, 0, 0, 'section', 'Gift order'), ($1, 1, 0, 'note', 'Pack with care')`, [o.orderId]);
    await update(updated('orders-updated.quantity.json', o));
    const after = await orderNow(o.orderId);
    expect(after.lines[0]?.qty).toBe('3.000');
    expect(after.texts).toEqual([{ afterLine: 0, kind: 'section', text: 'Gift order' }, { afterLine: 1, kind: 'note', text: 'Pack with care' }]);
  });

  it('records an older edit and skips it, so a late arrival never undoes a newer one', async () => {
    const o = await taken();
    await update(updated('orders-updated.quantity.json', o));
    await update(updated('orders-updated.address.json', o, (e) => { e['updated_at'] = '2026-12-05T10:30:00+05:30'; }));
    expect((await orderNow(o.orderId)).lines[0]?.qty).toBe('3.000');
    expect((await events(o.id)).map((e) => e.outcome)).toEqual(['held', 'applied', 'stale']);
  });

  it('holds an edit whose figures are off by more than a rupee, leaving the order as it was', async () => {
    const o = await taken();
    await update(updated('orders-updated.quantity.json', o, (e) => { (e['line_items'] as { tax_lines: { price: string }[] }[])[0]!.tax_lines[0]!.price = '100.00'; }));
    expect((await orderNow(o.orderId)).lines[0]?.qty).toBe('2.000');
    const r = await row(o.id);
    expect(r?.status).toBe('held');
    expect(r?.hold_reasons.map((h) => h.code)).toContain('tax_mismatch');
  });

  it('holds any edit once goods have gone, and changes nothing (D-21)', async () => {
    const o = await taken();
    const [{ d: date = '' } = {}] = await sql<{ d: string }>("select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d");
    // Paid in full by the store, so the delivery's credit check has nothing owing to judge.
    const payment = JSON.stringify({ id: String(randomBytes(6).readUIntBE(0, 6)), order_id: o.id, kind: 'sale', status: 'success', amount: '2360.00', currency: 'INR', test: false });
    await as(SHOP, async (ctx) => takeShopifyTransaction(ctx, await stored('POST /hooks/shopify/order-transactions-create', payment)));
    await as(STAFF, async (ctx) => {
      const order = await getOrderById(ctx, { id: o.orderId });
      const [batch] = await sql<{ id: string }>('select id from radcore.batches where item_id = $1', [state.item]);
      const { id } = await addDelivery(ctx, { orderId: o.orderId, locationId: state.place, businessDate: date, notes: null,
        lines: order.lines.map((l) => ({ orderLineId: l.id, qty: quantityString().parse(l.qty), batches: [{ batchId: batch?.id ?? '', qty: quantityString().parse(l.qty) }], serials: [] })) });
      await postDeliveryNow(ctx, { id });
    });
    await update(updated('orders-updated.quantity.json', o));
    expect((await orderNow(o.orderId)).lines[0]?.qty).toBe('2.000');
    const r = await row(o.id);
    expect([r?.status, r?.hold_reasons.map((h) => h.code)]).toEqual(['held', ['edit_after_delivery']]);
    expect((await events(o.id)).map((e) => e.outcome)).toEqual(['held', 'held']);
  });

  it('receives a payment that arrives while an edit is held, and holds an address edit once a draft delivery exists', async () => {
    const o = await taken();
    await update(updated('orders-updated.quantity.json', o, (e) => { (e['line_items'] as { tax_lines: { price: string }[] }[])[0]!.tax_lines[0]!.price = '100.00'; }));
    expect((await row(o.id))?.status).toBe('held');
    const payment = JSON.stringify({ id: String(randomBytes(6).readUIntBE(0, 6)), order_id: o.id, kind: 'sale', status: 'success', amount: '2360.00', currency: 'INR', test: false });
    await as(SHOP, async (ctx) => takeShopifyTransaction(ctx, await stored('POST /hooks/shopify/order-transactions-create', payment)));
    const [paid] = await sql<{ receipt_id: string | null }>('select receipt_id from radcore.channel_order_payments where order_external_id = $1', [o.id]);
    expect(paid?.receipt_id).not.toBeNull();
    // A draft delivery names the lines, so a later address edit is held too, before anything is written.
    const other = await taken();
    const [{ d: date = '' } = {}] = await sql<{ d: string }>("select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d");
    await as(STAFF, async (ctx) => {
      const order = await getOrderById(ctx, { id: other.orderId });
      const [batch] = await sql<{ id: string }>('select id from radcore.batches where item_id = $1', [state.item]);
      await addDelivery(ctx, { orderId: other.orderId, locationId: state.place, businessDate: date, notes: null,
        lines: order.lines.map((l) => ({ orderLineId: l.id, qty: quantityString().parse(l.qty), batches: [{ batchId: batch?.id ?? '', qty: quantityString().parse(l.qty) }], serials: [] })) });
    });
    await update(updated('orders-updated.address.json', other, (e) => { e['updated_at'] = '2026-12-05T12:00:00+05:30'; }));
    const [ship] = await sql<{ ship_to_address: string }>('select ship_to_address from radcore.sales_orders where id = $1', [other.orderId]);
    expect(ship?.ship_to_address).not.toContain('99 Changed Road');
    const r = await row(other.id);
    expect([r?.status, r?.hold_reasons.map((h) => h.code)]).toEqual(['held', ['edit_after_delivery']]);
  });

  it('makes the order when its first event is an update, and tries a held order again on the newest payload', async () => {
    const first = made('orders-create.paid.json');
    await as(STAFF, async (ctx) => { await listChannelItemsNow(ctx); });
    await create(first.body);
    await mapVariant(first.variant);
    const o = made('orders-create.paid.json', { variant: first.variant, sku: first.sku });
    await update(updated('orders-updated.quantity.json', o));
    const r = await row(o.id);
    expect(r?.status).toBe('taken');
    expect((await orderNow(r?.order_id ?? '')).lines[0]?.qty).toBe('3.000');
  });
});
