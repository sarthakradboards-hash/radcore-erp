// RAD-201 (M7-03; RC-138; ADR-013 §8) on a real PostgreSQL: what an online order was paid. A Shopify transaction's job puts the money
// into the Shopify settlements account for the order's customer, and the order's invoice, once posted, has it applied, so a paid
// online order is never chased. Set up like tools/shopify-orders.test.ts, whose fixtures and signing it shares.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { putGstRate } from '@radcore/lib-gst';
import { openFinancialYear } from '@radcore/lib-accounts';
import { percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { Settings, type Ctx, type Principal, type WebhookDelivery } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addDelivery, addInvoice, getDeliveryById, getOrderById, postDeliveryNow, postInvoiceNow, releaseOnlineOrderNow, takeShopifyOrder, takeShopifyTransaction,
} from '@radcore/lib-sales';
import { addCategory, addItem, addPlace, listChannelItemsNow, mapChannelItemNow } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

describe.skipIf(!url || !superUrl)('Shopify payments', { timeout: 60_000 }, () => {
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
  /** The fixture's transaction, for this order and under its own id. */
  const paid = (orderId: string, o: { kind?: string; status?: string; id?: string; currency?: string; amount?: string } = {}) => {
    const t = JSON.parse(fixture('order-transactions-create.paid.json')) as Record<string, unknown>;
    t['id'] = o.id ?? String(randomBytes(6).readUIntBE(0, 6));
    t['order_id'] = orderId;
    if (o.kind !== undefined) t['kind'] = o.kind;
    if (o.status !== undefined) t['status'] = o.status;
    if (o.currency !== undefined) t['currency'] = o.currency;
    if (o.amount !== undefined) t['amount'] = o.amount;
    return JSON.stringify(t);
  };
  const pay = async (body: string) => as(SHOP, async (ctx) => takeShopifyTransaction(ctx, await stored('POST /hooks/shopify/order-transactions-create', body)));
  const payments = (orderId: string) => sql<{ receipt_id: string | null; amount: string; applied_amount: string }>(
    'select receipt_id, amount, applied_amount from radcore.channel_order_payments where order_external_id = $1', [orderId]);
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

  it('takes the money into Shopify settlements, once however often it is sent, and ignores what is not a payment', async () => {
    const o = await taken();
    const body = paid(o.id);
    await pay(body);
    await pay(body);
    await pay(paid(o.id, { kind: 'authorization' }));
    await pay(paid(o.id, { status: 'failure' }));
    await pay(paid(o.id, { currency: 'USD' }));
    await pay(paid(o.id, { amount: '0.00' }));
    const [p, ...rest] = await payments(o.id);
    expect(rest).toHaveLength(0);
    expect(p).toMatchObject({ amount: '2360.00', applied_amount: '0.00' });
    const [receipt] = await sql<{ amount: string; kind: string; key: string }>(`select p.amount, p.kind, a.system_key as key from radcore.payments p
      join radcore.accounts a on a.id = p.account_id where p.id = $1`, [p?.receipt_id]);
    expect(receipt).toEqual({ amount: '2360.00', kind: 'receipt', key: 'shopify_settlements' });
  });

  it('keeps a payment that comes before its order, and receives it when the order is taken', async () => {
    const o = made('orders-create.paid.json');
    await as(STAFF, async (ctx) => { await listChannelItemsNow(ctx); });
    await pay(paid(o.id));
    expect(await payments(o.id)).toMatchObject([{ receipt_id: null, amount: '2360.00' }]);
    await create(o.body);
    await mapVariant(o.variant);
    const [held] = await sql<{ id: string }>('select id from radcore.channel_orders where external_id = $1', [o.id]);
    await as(STAFF, async (ctx) => { await releaseOnlineOrderNow(ctx, { id: held?.id ?? '' }); });
    expect((await payments(o.id))[0]?.receipt_id).not.toBeNull();
  });

  // ADR-006 §1: the order job and the payment job of one Shopify order take the same turn, straight after the period, so neither
  // reads before the other has committed. Forced here: the order job is held open after it has made its order, and the payment
  // job must wait on the turn (read from pg_locks, never a try-lock), then find the order taken and receive the money.
  it('makes the payment job wait for an order job that has not committed, so a paid order always gets its receipt', async () => {
    const seed = await taken();
    const o = made('orders-create.paid.json', { variant: seed.variant, sku: seed.sku });
    const key = `sales.shopify-order:${o.id}`;
    const turns = async (granted: boolean) => (await sql<{ n: number }>(`select count(*)::int n from pg_locks l where l.locktype = 'advisory'
      and l.granted = $1 and l.objsubid = 1 and l.classid::bigint = (hashtextextended($2, 0) >> 32) & 4294967295
      and l.objid::bigint = hashtextextended($2, 0) & 4294967295`, [granted, key]))[0]?.n;
    const gate = Promise.withResolvers<void>();
    const ordering = as(SHOP, async (ctx) => {
      await takeShopifyOrder(ctx, await stored('POST /hooks/shopify/orders-create', o.body));
      await gate.promise;
    });
    await vi.waitFor(async () => expect(await turns(true)).toBe(1), { timeout: 10_000 });
    const paying = pay(paid(o.id));
    await vi.waitFor(async () => expect(await turns(false)).toBe(1), { timeout: 10_000 });
    expect(await payments(o.id)).toHaveLength(0);
    gate.resolve();
    await ordering;
    await paying;
    expect(await payments(o.id)).toMatchObject([{ amount: '2360.00' }]);
    expect((await payments(o.id))[0]?.receipt_id).not.toBeNull();
  });

  it('applies the payment to the order\'s invoice when it is posted: the invoice is paid, not chased (RC-138)', async () => {
    const o = await taken();
    await pay(paid(o.id));
    const [{ d: date = '' } = {}] = await sql<{ d: string }>("select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d");
    const invoice = await as(STAFF, async (ctx) => {
      const order = await getOrderById(ctx, { id: o.orderId });
      const [batch] = await sql<{ id: string }>('select id from radcore.batches where item_id = $1', [state.item]);
      const { id } = await addDelivery(ctx, { orderId: o.orderId, locationId: state.place, businessDate: date, notes: null,
        lines: order.lines.map((l) => ({ orderLineId: l.id, qty: quantityString().parse(l.qty), batches: [{ batchId: batch?.id ?? '', qty: quantityString().parse(l.qty) }], serials: [] })) });
      await postDeliveryNow(ctx, { id });
      const delivered = await getDeliveryById(ctx, { id });
      const inv = await addInvoice(ctx, { partyId: order.partyId, businessDate: date, notes: null, shipTo: null,
        lines: delivered.lines.map((d) => ({ deliveryLineId: d.id, qty: quantityString().parse(d.qty) })) });
      await postInvoiceNow(ctx, inv);
      return inv.id;
    });
    const [applied] = await sql<{ n: string }>("select coalesce(sum(amount), 0) n from radcore.payment_allocations where document_id = $1 and direction = 'apply'", [invoice]);
    expect(applied?.n).toBe('2360.00');
    expect((await payments(o.id))[0]?.applied_amount).toBe('2360.00');
  });
});
