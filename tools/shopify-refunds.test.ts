// RAD-201 (M7-03; ADR-013 §8; D-21) on a real PostgreSQL: a Shopify refund. It becomes a credit-note draft sent for approval, against
// the order's posted invoice, its refund paid out of the Shopify settlements account when approved; one that can't be drafted
// cleanly (no invoice yet, figures off) is held, the order's row showing why. Set up like tools/shopify-payments.test.ts.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty } from '@radcore/lib-accounts';
import { quantityString } from '@radcore/lib-common';
import type { Principal } from '@radcore/lib-platform';
import {
  addDelivery, addInvoice, getInvoiceById, getCreditNoteById, getDeliveryById, closeOnlineOrderRefundNow, getOrderById, listOnlineOrdersNow, postDeliveryNow, postInvoiceNow, rejectOnlineOrderNow, takeShopifyRefund,
} from '@radcore/lib-sales';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, made, paid, shopifyHarness, tag } from './shopify-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const REFUNDER: Principal = { kind: 'system', name: 'shopify-refunds', permissions: ['sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read', 'credit_notes:write'] };
const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'sales',
  permissions: ['online_orders:review', 'integrations:manage', 'sales:read', 'sales:write', 'parties:read', 'parties:write', 'items:read', 'items:write', 'gst:write', 'cost:read', 'locations:write', 'company:write',
    'deliveries:read', 'deliveries:write', 'invoices:read', 'invoices:write', 'credit_notes:write'] };
it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the Shopify payment tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('Shopify refunds', { timeout: 60_000 }, () => {
  const { pool, su, state, as, sql, stored, row, pay, taken, stockedItem } = shopifyHarness(url, superUrl);

  beforeAll(stockedItem);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  const refund = (orderId: string, o: { id?: string; cash?: string } = {}) => {
    const r = JSON.parse(fixture('refunds-create.partial.json')) as Record<string, unknown> & { transactions: { amount: string }[]; refund_line_items: { line_item: { variant_id: string } }[] };
    r['id'] = o.id ?? String(randomBytes(6).readUIntBE(0, 6));
    r['order_id'] = orderId;
    if (o.cash !== undefined) r.transactions[0]!.amount = o.cash;
    return r;
  };
  const refunds = (orderId: string) => sql<{ status: string; credit_note_id: string | null; hold_reasons: { code: string }[] }>(
    'select status, credit_note_id, hold_reasons from radcore.channel_order_refunds where order_external_id = $1', [orderId]);
  const takeRefund = async (r: object) => as(REFUNDER, async (ctx) => takeShopifyRefund(ctx, await stored('POST /hooks/shopify/refunds-create', JSON.stringify(r))));
  /** The order's variant on a refund body: the one this order's line carries. */
  const withVariant = (r: ReturnType<typeof refund>, o: { variant: string }) => { r.refund_line_items[0]!.line_item.variant_id = o.variant; return r; };
  /** A taken order, paid, delivered and its invoice posted; the invoice's id. */
  const invoiced = async (order0?: ReturnType<typeof made>) => {
    const o = await taken(order0);
    await pay(paid(o.id));
    const [{ d: date = '' } = {}] = await sql<{ d: string }>("select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d");
    const invoice = await as(STAFF, async (ctx) => {
      const order = await getOrderById(ctx, { id: o.orderId });
      const [batch] = await sql<{ id: string }>('select id from radcore.batches where item_id = $1', [state.item]);
      const { id } = await addDelivery(ctx, { orderId: o.orderId, locationId: state.place, businessDate: date, notes: null,
        lines: order.lines.map((l) => ({ orderLineId: l.id, qty: quantityString().parse(l.qty), batches: [{ batchId: batch?.id ?? '', qty: quantityString().parse(l.qty) }], serials: [] })) });
      await postDeliveryNow(ctx, { id });
      const delivered = await getDeliveryById(ctx, { id });
      const inv = await addInvoice(ctx, { partyId: order.partyId, businessDate: date, notes: null,
        lines: delivered.lines.map((d) => ({ deliveryLineId: d.id, qty: quantityString().parse(d.qty) })) });
      await postInvoiceNow(ctx, inv);
      return inv.id;
    });
    return { ...o, invoice };
  };

  // RAD-254: the invoice takes the ship-to Shopify gave, so a customer billed in one state and shipped to another pays IGST.
  it('bills an online order shipped to another state with IGST', async () => {
    const o = made('orders-create.paid.json');
    await as(STAFF, (ctx) => addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27',
      phone: o.phone, email: null, addressLine1: '12 MG Road', addressLine2: null, city: 'Pune', pincode: '411001' }));
    const body = JSON.parse(o.body) as { shipping_address: { province_code: string } };
    body.shipping_address.province_code = 'KA';
    const { invoice } = await invoiced({ ...o, body: JSON.stringify(body) });
    const bill = await as(STAFF, (ctx) => getInvoiceById(ctx, { id: invoice }));
    expect([bill.buyer?.stateCode, bill.shipTo?.stateCode, bill.placeOfSupply, bill.cgst, bill.igst]).toEqual(['27', '29', '29', '0.00', expect.not.stringMatching(/^0\.00$/)]);
  });

  it('makes a credit-note draft for approval from a refund, its refund to come out of Shopify settlements, once however often it is sent', async () => {
    const o = await invoiced();
    const body = withVariant(refund(o.id), o);
    await takeRefund(body);
    await takeRefund(body);
    const [r, ...rest] = await refunds(o.id);
    expect(rest).toHaveLength(0);
    expect(r).toMatchObject({ status: 'drafted' });
    const note = await as(STAFF, (ctx) => getCreditNoteById(ctx, { id: r?.credit_note_id ?? '' }));
    expect([note.status, note.kind, note.invoiceId, note.total, note.refund?.amount, note.approval]).toEqual(['draft', 'value', o.invoice, '1180.00', '1180.00', 'pending']);
    const [account] = await sql<{ key: string }>('select system_key as key from radcore.accounts where id = $1', [note.refund?.accountId]);
    expect(account?.key).toBe('shopify_settlements');
    // The order stays taken: nothing is held when the draft was made.
    expect((await row(o.id))?.status).toBe('taken');
  });

  it('holds a refund that comes before any invoice, drafting nothing and saying so on the order', async () => {
    const o = await taken();
    await takeRefund(withVariant(refund(o.id), o));
    expect((await refunds(o.id))[0]).toMatchObject({ status: 'held', credit_note_id: null, hold_reasons: [{ code: 'refund_no_invoice' }] });
    // The order itself stays taken; the held refund is an entry of its own on the review list.
    expect((await row(o.id))?.status).toBe('taken');
    const { items } = await as(STAFF, (ctx) => listOnlineOrdersNow(ctx, {}));
    expect(items.find((i) => i.label === o.label)).toMatchObject({ status: 'taken', reasons: [{ code: 'refund_held' }] });
  });

  it('drafts a refund up to a rupee off the credit note either way, the refund capped at the note, and holds one more than a rupee over', async () => {
    const o = await invoiced();
    await takeRefund(withVariant(refund(o.id, { cash: '1180.50' }), o));
    const [r] = await refunds(o.id);
    expect(r?.status).toBe('drafted');
    expect((await as(STAFF, (ctx) => getCreditNoteById(ctx, { id: r?.credit_note_id ?? '' }))).refund?.amount).toBe('1180.00');
    const p = await invoiced();
    await takeRefund(withVariant(refund(p.id, { cash: '1181.50' }), p));
    expect((await refunds(p.id))[0]).toMatchObject({ status: 'held', hold_reasons: [{ code: 'refund_total_mismatch' }] });
  });

  it('holds a refund whose money is more than a rupee off the credit note, drafting nothing', async () => {
    const o = await invoiced();
    await takeRefund(withVariant(refund(o.id, { cash: '900.00' }), o));
    const [r] = await refunds(o.id);
    expect([r?.status, r?.credit_note_id, r?.hold_reasons.map((h) => h.code)]).toEqual(['held', null, ['refund_total_mismatch']]);
    expect((await sql('select id from radcore.credit_notes where invoice_id = $1', [o.invoice]))).toHaveLength(0);
  });

  it('shows a held refund on the review list whatever its order’s status, a cancelled order or an unknown one included', async () => {
    const o = await taken();
    await sql("update radcore.channel_orders set status = 'cancelled' where external_id = $1", [o.id]);
    const body = withVariant(refund(o.id), o);
    await takeRefund(body);
    const unknown = refund(String(randomBytes(6).readUIntBE(0, 6)));
    await takeRefund(unknown);
    const { items } = await as(STAFF, (ctx) => listOnlineOrdersNow(ctx, {}));
    const mine = items.find((i) => i.label === o.label);
    expect([mine?.status, mine?.reasons.map((r) => r.code)]).toEqual(['cancelled', ['refund_held']]);
    expect(mine?.reasons[0]?.message).toContain(`Refund ${String(body['id'])}`);
    expect(items.some((i) => i.label === `Refund ${String(unknown['id'])}`)).toBe(true);
  });

  it('closes a held refund once a person has dealt with it by hand, and setting its order’s hold aside leaves it held', async () => {
    const a = await taken();
    await takeRefund(withVariant(refund(a.id), a));
    const listed = async (label: string | null) => (await as(STAFF, (ctx) => listOnlineOrdersNow(ctx, {}))).items.filter((i) => i.label === label);
    const [entry] = await listed(a.label);
    await as(STAFF, (ctx) => closeOnlineOrderRefundNow(ctx, { id: entry?.refundId ?? '', reason: 'Paid back by hand' }));
    expect((await refunds(a.id))[0]?.status).toBe('closed');
    expect(await listed(a.label)).toHaveLength(0);
    await expect(as(STAFF, (ctx) => closeOnlineOrderRefundNow(ctx, { id: entry?.refundId ?? '', reason: 'Again' }))).rejects.toMatchObject({ code: 'wrong_status' });
    // An order held for a person with a held refund: setting the order aside is about the order only, the refund stays held.
    const b = await taken();
    await takeRefund(withVariant(refund(b.id), b));
    await sql("update radcore.channel_orders set status = 'held' where external_id = $1", [b.id]);
    await as(STAFF, async (ctx) => rejectOnlineOrderNow(ctx, { id: (await row(b.id))?.id ?? '', reason: 'Dealt with by hand' }));
    expect((await refunds(b.id))[0]?.status).toBe('held');
    expect(await listed(b.label)).toHaveLength(1);
  });

  it('holds a refund in another currency, one that names no goods, and one for an order not taken, drafting nothing', async () => {
    const o = await invoiced();
    const usd = withVariant(refund(o.id), o);
    (usd as unknown as { transactions: { currency: string }[] }).transactions[0]!.currency = 'USD';
    const bare = withVariant(refund(o.id), o);
    bare['refund_line_items'] = [];
    await takeRefund(usd);
    await takeRefund(bare);
    const codes = (await refunds(o.id)).map((r) => r.hold_reasons.map((h) => h.code).sort().join());
    expect(codes.sort()).toEqual(['currency', 'refund_no_lines']);
    const other = refund(String(randomBytes(6).readUIntBE(0, 6)));
    await takeRefund(other);
    expect((await refunds(String(other['order_id'])))[0]).toMatchObject({ status: 'held', hold_reasons: [{ code: 'refund_no_order' }] });
    expect(await sql('select id from radcore.credit_notes where invoice_id = $1', [o.invoice])).toHaveLength(0);
  });
});
