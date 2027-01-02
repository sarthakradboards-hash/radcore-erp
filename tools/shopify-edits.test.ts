// RAD-201 (M7-03; ADR-013 §3, §5, §8; D-21) on a real PostgreSQL: an online order edited after it was made. Before any delivery the
// edit changes the order through its own checks; after the goods have gone it is held, the order left as it was; an older event is
// recorded and skipped. Set up like tools/shopify-payments.test.ts.
import { randomBytes } from 'node:crypto';
import { quantityString } from '@radcore/lib-common';
import { addDelivery, getOrderById, postDeliveryNow, takeShopifyTransaction, takeShopifyUpdate } from '@radcore/lib-sales';
import { listChannelItemsNow } from '@radcore/lib-stock';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, made, SHOP, shopifyHarness, STAFF } from './shopify-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the Shopify payment tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('Shopify edits', { timeout: 60_000 }, () => {
  const { pool, su, state, as, sql, stored, create, row, mapVariant, taken, stockedItem } = shopifyHarness(url, superUrl);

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
  const orderNow = (orderId: string) => as(STAFF, (ctx) => getOrderById(ctx, { id: orderId }));

  beforeAll(stockedItem);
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

  it('works the GST out again when an edit moves the delivery to another state', async () => {
    const o = await taken();
    const gst = async () => {
      const a = (await orderNow(o.orderId)).amounts;
      return [a.placeOfSupply, a.cgst, a.sgst, a.igst];
    };
    expect(await gst()).toEqual(['27', '180.00', '180.00', '0.00']);
    await update(updated('orders-updated.address.json', o, (e) => { (e['shipping_address'] as { province_code: string }).province_code = 'GJ'; }));
    expect((await row(o.id))?.status).toBe('taken');
    expect(await gst()).toEqual(['24', '0.00', '0.00', '360.00']);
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
