// RAD-201 (M7-03; RC-138; ADR-013 §8) on a real PostgreSQL: what an online order was paid. A Shopify transaction's job puts the money
// into the Shopify settlements account for the order's customer, and the order's invoice, once posted, has it applied, so a paid
// online order is never chased. Set up like tools/shopify-orders.test.ts, whose fixtures and signing it shares.
import { quantityString } from '@radcore/lib-common';
import { addDelivery, addInvoice, getDeliveryById, getOrderById, postDeliveryNow, postInvoiceNow, releaseOnlineOrderNow, takeShopifyOrder } from '@radcore/lib-sales';
import { listChannelItemsNow } from '@radcore/lib-stock';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { made, paid, SHOP, shopifyHarness, STAFF } from './shopify-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the Shopify payment tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('Shopify payments', { timeout: 60_000 }, () => {
  const { pool, su, state, as, sql, stored, create, mapVariant, pay, taken, stockedItem } = shopifyHarness(url, superUrl);

  const payments = (orderId: string) => sql<{ receipt_id: string | null; amount: string; applied_amount: string }>(
    'select receipt_id, amount, applied_amount from radcore.channel_order_payments where order_external_id = $1', [orderId]);
  beforeAll(stockedItem);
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
