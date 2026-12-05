// RAD-197 (M7-02; RC-067, RC-139, RC-140, RC-141; ADR-013) on a real PostgreSQL: the own Shopify store's orders through the
// production path. A synthetic fixture, signed here with a test secret, goes through the real route and intake; its job then
// makes a confirmed order in lib-sales, or holds it for a person. Held: a test order, an unmapped variant (until a person maps
// it), a wrong tax. A cancel before its create makes no order, a replay changes nothing. Here in tools/ since it calls the
// API with fetch (ADR-002 L8).
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { putGstRate } from '@radcore/lib-gst';
import { addParty, openFinancialYear } from '@radcore/lib-accounts';
import { percentString } from '@radcore/lib-common';
import {
  createSecrets, loadConfig, Settings, storeSecret, type Ctx, type Principal, type RequestGuards, type WebhookDelivery,
} from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  listOnlineOrdersNow, rejectOnlineOrderNow, releaseOnlineOrderNow, shopifyCancelJob, shopifyOrderJob, takeShopifyCancel, takeShopifyOrder,
} from '@radcore/lib-sales';
import { addCategory, addItem, listChannelItemsNow, mapChannelItemNow } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import { priceListFrom } from './price-list-fixture.ts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import webhooks from '../apps/api/src/routes/hooks.ts';
import { unitPriceString } from '@radcore/lib-common';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ APP_ENV: 'ci', NODE_ENV: 'test', DATABASE_URL: url ?? '' }), 'api');
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// What the worker runs a Shopify job as (apps/worker's sales.shopify-order), and a person who reviews held orders.
const SHOP: Principal = { kind: 'system', name: 'shopify-orders', permissions: ['sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read'] };
const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'sales',
  permissions: ['online_orders:review', 'integrations:manage', 'sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read', 'items:write', 'gst:write', 'cost:read', 'locations:write', 'company:write'] };
const SECRET = 'shopify-test-secret-'.repeat(2);
const tag = () => randomBytes(5).toString('hex').toUpperCase();
const fixture = (name: string) => readFileSync(new URL(`../packages/lib-integrations/fixtures/shopify/${name}`, import.meta.url), 'utf8');
const mobile = () => `+919${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
const sign = (body: string, secret = SECRET) => createHmac('sha256', secret).update(body).digest('base64');

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the Shopify order tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('Shopify orders', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const owner = createDatabase(su);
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
  const state: { base: string; item: string; list: string; stops: { stop(): Promise<void> }[] } = { base: '', item: '', list: '', stops: [] };
  const guards: RequestGuards = { address: async () => 0, person: async () => 0 };
  const log = { info: () => undefined, error: () => undefined };
  const alert = vi.fn<(message: string, key?: string) => Promise<void>>(async () => undefined);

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
  const cancel = async (body: string) => as(SHOP, async (ctx) => takeShopifyCancel(ctx, await stored('POST /hooks/shopify/orders-cancelled', body)));
  const row = async (id: string) => (await sql<{ id: string; status: string; order_id: string | null; hold_reasons: { code: string }[] }>(
    "select id, status, order_id, hold_reasons from radcore.channel_orders where external_id = $1", [id]))[0];
  const orderOf = async (orderId: string | null) => (await sql<{ status: string; number: string | null; total: string; place_of_supply: string;
    ship_to_state_code: string; paid_online: string | null }>('select status, number, total, place_of_supply, ship_to_state_code, paid_online from radcore.sales_orders where id = $1',
    [orderId]))[0];
  const mapVariant = async (variant: string) => {
    const [item] = await sql<{ id: string }>('select id from radcore.channel_items where external_id = $1', [variant]);
    await as(STAFF, (ctx) => mapChannelItemNow(ctx, { id: item?.id ?? '', itemId: state.item }));
  };

  beforeAll(async () => {
    const asOwner = <R>(work: (ctx: Ctx) => Promise<R>) => runInTransaction(owner, WRITE, { kind: 'system', name: 'set-secret', permissions: [] }, randomUUID(), work);
    await storeSecret(asOwner, createSecrets(config().secrets), 'sales.shopify_webhook_secret', SECRET);
    const server = await listen(createApp(config(), log, { db, routes: [], webhooks, authenticate: async () => null, secrets: createSecrets(config().secrets), guards, alert }), 0, '127.0.0.1');
    state.stops.push(server);
    state.base = `http://127.0.0.1:${server.port}`;
    // An item rated 18%, as the fixtures' prices (1180 including GST) are.
    state.item = await as(STAFF, async (ctx) => {
      await openFinancialYear(ctx, '2026-11-15');
      const { id: categoryId } = await addCategory(ctx, { name: `Shopify ${tag()}` });
      const hsn = `6506${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-01-01', rate: percentString().parse('18'), source: 'Notification 1/2017-CT(R)', note: null, reason: 'Test' });
      return (await addItem(ctx, { sku: `H-${tag()}`, name: 'Helmet', categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false,
        purchasePrice: unitPriceString().parse('1') })).id;
    });
    // The shop's price, net of GST, is on the default list, so a paid order has no discount to judge.
    state.list = await priceListFrom(su, '2025-01-01', { [state.item]: '1000' });
  });
  afterAll(async () => {
    for (const s of state.stops) await s.stop();
    await pool.end();
    await su.end();
  });

  it('refuses an unsigned or wrongly signed delivery, and stores a signed one once, however often it is sent', async () => {
    const { body } = made('orders-create.paid.json');
    const post = (sig: string) => fetch(`${state.base}/hooks/shopify/orders-create`, { method: 'POST', body,
      headers: { 'content-type': 'application/json', 'x-shopify-hmac-sha256': sig } });
    expect((await post(sign(body, 'another-secret'))).status).toBe(401);
    expect((await post('not-a-signature')).status).toBe(401);
    expect((await post(sign(body))).status).toBe(200);
    expect((await post(sign(body))).status).toBe(200);
    const sha = createHash('sha256').update(body).digest('hex');
    expect((await sql<{ n: string }>("select count(*) n from radcore.webhook_deliveries where body_sha256 = $1", [sha]))[0]?.n).toBe('1');
  });

  it('takes a paid order as a confirmed sales order, in the shipping state, once however often it is repeated (RC-139, RC-067)', async () => {
    const o = made('orders-create.paid.json');
    await as(STAFF, async (ctx) => { await listChannelItemsNow(ctx); });
    await create(o.body);
    // Unmapped at first: held, and its variant is listed for mapping, proposing nothing since no SKU matches.
    expect((await row(o.id))?.status).toBe('held');
    await mapVariant(o.variant);
    const [held] = (await as(STAFF, (ctx) => listOnlineOrdersNow(ctx, { status: 'held' }))).items.filter((i) => i.label === o.label);
    expect(held?.reasons.map((r) => r.code)).toEqual(['unmapped_variant']);
    const out = await as(STAFF, (ctx) => releaseOnlineOrderNow(ctx, { id: held?.id ?? '' }));
    expect(await orderOf(out.orderId)).toMatchObject({ status: 'confirmed', total: '2360.00', place_of_supply: '27', ship_to_state_code: '27', paid_online: '2360.00' });
    // The same order again, and a repeat, make no second order.
    await create(o.body);
    expect(await sql("select id from radcore.sales_orders where notes = $1", [`Shopify order ${o.label}`])).toHaveLength(1);
    expect((await row(o.id))?.status).toBe('taken');
  });

  it('takes a mapped paid order at once, with no human step', async () => {
    const first = made('orders-create.paid.json');
    await create(first.body);
    await mapVariant(first.variant);
    const o = { ...made('orders-create.paid.json', { variant: first.variant, sku: first.sku }) };
    await create(o.body);
    const r = await row(o.id);
    expect(JSON.stringify(r)).toContain('"taken"');
    expect(await orderOf(r?.order_id ?? null)).toMatchObject({ status: 'confirmed', total: '2360.00' });
  });

  it('holds a test order, a wrong tax and an unmapped variant, and lets a person release or reject each', async () => {
    const seed = made('orders-create.paid.json');
    await create(seed.body);
    await mapVariant(seed.variant);
    const test = made('orders-create.test.json', { variant: seed.variant, sku: seed.sku });
    const wrong = made('orders-create.wrong-tax.json', { variant: seed.variant, sku: seed.sku });
    const unmapped = made('orders-create.unmapped.json');
    for (const o of [test, wrong, unmapped]) await create(o.body);
    expect((await row(test.id))?.hold_reasons.map((r) => r.code)).toEqual(['test_order']);
    expect((await row(wrong.id))?.hold_reasons.map((r) => r.code)).toContain('tax_mismatch');
    expect((await row(unmapped.id))?.hold_reasons.map((r) => r.code)).toEqual(['unmapped_variant']);
    // Nothing was made for any of them: no party, no order.
    for (const o of [test, wrong, unmapped]) {
      expect((await row(o.id))?.order_id).toBeNull();
      expect(await sql('select id from radcore.parties where phone = $1', [o.phone])).toHaveLength(0);
    }
    // Releasing the unmapped one still fails: it isn't mapped.
    await expect(as(STAFF, async (ctx) => releaseOnlineOrderNow(ctx, { id: (await row(unmapped.id))?.id ?? '' }))).rejects.toMatchObject({ code: 'cannot_release' });
    await mapVariant(unmapped.variant);
    const released = await as(STAFF, async (ctx) => releaseOnlineOrderNow(ctx, { id: (await row(unmapped.id))?.id ?? '' }));
    expect((await orderOf(released.orderId))?.status).toBe('confirmed');
    // A test order released by a person is taken (they judged it); a wrong tax is rejected with a reason.
    const t = await as(STAFF, async (ctx) => releaseOnlineOrderNow(ctx, { id: (await row(test.id))?.id ?? '' }));
    expect((await orderOf(t.orderId))?.status).toBe('confirmed');
    await as(STAFF, async (ctx) => rejectOnlineOrderNow(ctx, { id: (await row(wrong.id))?.id ?? '', reason: 'Shopify’s tax line is wrong' }));
    expect((await row(wrong.id))?.status).toBe('rejected');
    await expect(as(STAFF, async (ctx) => rejectOnlineOrderNow(ctx, { id: (await row(wrong.id))?.id ?? '', reason: 'Again' }))).rejects.toMatchObject({ code: 'wrong_status' });
  });

  it('makes no order from a create that comes after its cancel, and cancels a confirmed order with nothing delivered (RC-067)', async () => {
    const o = made('orders-create.paid.json');
    const cancelled = JSON.parse(o.body) as { updated_at: string; cancelled_at: string };
    cancelled.updated_at = '2026-12-05T11:00:00+05:30';
    cancelled.cancelled_at = cancelled.updated_at;
    await cancel(JSON.stringify(cancelled));
    await create(o.body);
    expect(await row(o.id)).toMatchObject({ status: 'cancelled', order_id: null });
    expect(await sql('select id from radcore.parties where phone = $1', [o.phone])).toHaveLength(0);
    // A confirmed order, then its cancel.
    const seed = made('orders-create.paid.json');
    await create(seed.body);
    await mapVariant(seed.variant);
    const p = made('orders-create.paid.json', { variant: seed.variant, sku: seed.sku });
    await create(p.body);
    const orderId = (await row(p.id))?.order_id ?? null;
    expect((await orderOf(orderId))?.status).toBe('confirmed');
    const later = { ...(JSON.parse(p.body) as object), updated_at: '2026-12-05T11:00:00+05:30', cancelled_at: '2026-12-05T11:00:00+05:30' };
    await cancel(JSON.stringify(later));
    expect((await orderOf(orderId))?.status).toBe('cancelled');
    expect((await row(p.id))?.status).toBe('cancelled');
    // An older event after it is skipped, not applied.
    await cancel(JSON.stringify(later));
    expect(await sql('select outcome from radcore.channel_order_events where channel_order_id = $1 order by created_at', [(await row(p.id))?.id])).toEqual([
      { outcome: 'applied' }, { outcome: 'applied' }, { outcome: 'stale' }]);
  });

  it('names the jobs the worker runs', () => {
    expect([shopifyOrderJob.name, shopifyCancelJob.name]).toEqual(['sales.shopify-order', 'sales.shopify-cancel']);
  });
  const STORES: Principal = { kind: 'user', userId: randomUUID(), role: 'stores', permissions: ['online_orders:review'] };
  const partyWith = (phone: string, o: { kinds?: ('customer' | 'dealer')[]; gstin?: string | null } = {}) => as(STAFF, (ctx) => addParty(ctx, { name: `Existing ${tag()}`,
    kinds: o.kinds ?? ['customer'], gstin: o.gstin ?? null, pan: null, composition: false, stateCode: '27', phone, email: null, addressLine1: null,
    addressLine2: null, city: null, pincode: null }));

  it('never books to a party that only shares the shopper’s phone: a dealer or several parties hold it, a plain customer is taken (ADR-013 §5)', async () => {
    const mapped = made('orders-create.paid.json');
    await create(mapped.body);
    await mapVariant(mapped.variant);
    const sku = mapped.sku;
    const order = (kinds?: ('customer' | 'dealer')[]) => ({ o: made('orders-create.paid.json', { variant: mapped.variant, sku }), kinds });
    const plain = order();
    await partyWith(plain.o.phone);
    await create(plain.o.body);
    expect((await row(plain.o.id))?.status).toBe('taken');
    const dealer = order(['customer', 'dealer']);
    await partyWith(dealer.o.phone, { kinds: ['customer', 'dealer'] });
    await create(dealer.o.body);
    expect((await row(dealer.o.id))?.hold_reasons.map((r) => r.code)).toEqual(['party_unsure']);
    const twice = order();
    await partyWith(twice.o.phone);
    await partyWith(twice.o.phone);
    await create(twice.o.body);
    expect((await row(twice.o.id))?.hold_reasons.map((r) => r.code)).toEqual(['party_unsure']);
    // A person who looked releases the one match; several still can't be told apart.
    await expect(as(STAFF, async (ctx) => releaseOnlineOrderNow(ctx, { id: (await row(twice.o.id))?.id ?? '' }))).rejects.toMatchObject({ code: 'cannot_release' });
    const released = await as(STAFF, async (ctx) => releaseOnlineOrderNow(ctx, { id: (await row(dealer.o.id))?.id ?? '' }));
    expect((await orderOf(released.orderId))?.status).toBe('confirmed');
  });

  it('holds an order in another currency, and lets stores (online_orders:review only) release a held one', async () => {
    const mapped = made('orders-create.paid.json');
    await create(mapped.body);
    await mapVariant(mapped.variant);
    const usd = made('orders-create.paid.json', { variant: mapped.variant, sku: mapped.sku });
    const body = JSON.parse(usd.body) as { currency: string };
    body.currency = 'USD';
    await create(JSON.stringify(body));
    expect((await row(usd.id))?.hold_reasons.map((r) => r.code)).toContain('currency');
    const test = made('orders-create.test.json', { variant: mapped.variant, sku: mapped.sku });
    await create(test.body);
    const out = await as(STORES, async (ctx) => releaseOnlineOrderNow(ctx, { id: (await row(test.id))?.id ?? '' }));
    expect((await orderOf(out.orderId))?.status).toBe('confirmed');
  });
});
