// RAD-234: the owner's approval of an order also lets that order's plain delivery and invoice through (ADR-007 §9), whole
// or in parts, while they raise only issues of the approved kinds and the party owes no more than the order's override_after,
// and the order is as approved. Each refusal is tested, and two orders' deliveries posted at the same moment. Each test
// makes its own party, item and place, so the shuffled order doesn't matter.
import { percentString, unitPriceString } from '@radcore/lib-common';
import { decideApproval } from '@radcore/lib-platform';
import { addInvoice, askOrderOverride, changeOrder, confirmOrderNow, getDeliveryById, getInvoiceById, getOrderById, orderOverride, postDeliveryNow } from '@radcore/lib-sales';
import { describe, expect, it } from 'vitest';
import { url, superUrl, DATE, LOW, HIGH, q, approvalWorld } from './approval-world.ts';

describe.skipIf(!url || !superUrl)('an order approval covers its delivery and invoice', () => {
  const { su, run, setup, limit, order, draftDelivery, grow, postDelivery, postInvoice } = approvalWorld('order-covers');
  type At = Awaited<ReturnType<typeof setup>>;
  const draftInvoice = (at: At, deliveryId: string, qty: string, price: { rate?: string; discountPercent?: string } = {}) => run(async (ctx) => {
    const deliveryLineId = (await getDeliveryById(ctx, { id: deliveryId })).lines[0]?.id ?? '';
    return (await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, shipTo: null,
      lines: [{ deliveryLineId, qty: q(qty), rate: unitPriceString().parse(price.rate ?? '50'),
        ...(price.discountPercent === undefined ? {} : { discountPercent: percentString({ max: '100' }).parse(price.discountPercent) }) }] })).id;
  }, at.maker);
  /** A confirmed order of `qty` on its owner's approval (105.00 owed then), under a limit of 100.00. */
  const approvedOrder = async (at: At, qty = '2', discount = '0') => {
    const orderId = await order(at, qty, discount);
    await request(at, orderId);
    await run((ctx) => confirmOrderNow(ctx, { id: orderId }), at.maker);
    return orderId;
  };
  const request = async (at: At, id: string) => {
    const ask = await run((ctx) => askOrderOverride(ctx, { id }), at.maker);
    await run((ctx) => decideApproval(ctx, orderOverride, ask.id, { decision: 'approve', versionHash: ask.versionHash }), at.approver);
  };
  const stored = async (table: string, id: string) =>
    (await su.query<{ v: string | null; a: string | null }>(`select override_version as v, override_after::text as a from radcore.${table} where id = $1`, [id])).rows[0];
  const setOrder = (id: string, set: string) => su.query(`with p as (select set_config('app.principal', 'system:test', true))
    update radcore.sales_orders set ${set} from p where id = $1`, [id]);

  it('lets a delivery in parts and an invoice through on the order\'s approval, and records it', async () => {
    const a = await setup(LOW);
    // Four at 52.50 are 210.00 owed; each part of two comes to 105.00, rupees as the order's total is. (Parts that each round
    // up could sum past the approved figure by a rupee: that asks again, never a tolerance.)
    const orderId = await approvedOrder(a, '4');
    const first = await draftDelivery(a, orderId, '2');
    const second = await draftDelivery(a, orderId, '2');
    expect([await postDelivery(a, first), await postDelivery(a, second)]).toEqual(['ok', 'ok']);
    const invoiceId = await draftInvoice(a, first, '2');
    expect(await postInvoice(a, invoiceId)).toBe('ok');
    // Read back, each names the order whose approval let it through.
    const number = (await run((ctx) => getOrderById(ctx, { id: orderId }), a.maker)).number;
    expect(await Promise.all([run((ctx) => getInvoiceById(ctx, { id: invoiceId }), a.maker), run((ctx) => getDeliveryById(ctx, { id: first }), a.maker)]
      .map(async (p) => (await p).approvedBy?.number))).toEqual([number, number]);
    const approval = await stored('sales_orders', orderId);
    expect(approval?.a).toBe('210.00');
    for (const [table, id] of [['deliveries', first], ['deliveries', second], ['invoices', invoiceId]] as const) {
      expect(await stored(table, id)).toEqual(approval);
    }
  });

  it('refuses a delivery and an invoice once the party owes more than was approved', async () => {
    const a = await setup(LOW);
    const orderId = await approvedOrder(a);
    const deliveryId = await draftDelivery(a, orderId, '1');
    await grow(a);
    expect(await postDelivery(a, deliveryId)).toBe('needs_override');
    // The stop says the approval was outgrown.
    expect(await run((ctx) => postDeliveryNow(ctx, { id: deliveryId }), a.maker).catch((e: unknown) => String(e))).toContain('approval no longer covers it');
    // An invoice of a delivery posted earlier, the balance grown since.
    const b = await setup(LOW);
    const bOrder = await approvedOrder(b);
    const bDelivery = await draftDelivery(b, bOrder, '2');
    expect(await postDelivery(b, bDelivery)).toBe('ok');
    const invoiceId = await draftInvoice(b, bDelivery, '1');
    await grow(b);
    expect(await postInvoice(b, invoiceId)).toBe('needs_override');
  });

  it('refuses an order that was not approved, with its figure null, or changed or approved again since', async () => {
    // Another order's approval is no cover: this one was confirmed under a high limit and has none of its own.
    const a = await setup(LOW);
    await approvedOrder(a);
    await limit(a, HIGH);
    const other = await order(a, '2');
    await run((ctx) => confirmOrderNow(ctx, { id: other }), a.maker);
    await limit(a, LOW);
    expect(await postDelivery(a, await draftDelivery(a, other, '2'))).toBe('needs_override');
    // No figure recorded (approved before RAD-135).
    const b = await setup(LOW);
    const bOrder = await approvedOrder(b);
    await setOrder(bOrder, 'override_after = null');
    expect(await postDelivery(b, await draftDelivery(b, bOrder, '2'))).toBe('needs_override');
    // Its approved version no longer the order's own: stale.
    const c = await setup(LOW);
    const cOrder = await approvedOrder(c);
    await setOrder(cOrder, "override_version = 'stale'");
    expect(await postDelivery(c, await draftDelivery(c, cOrder, '2'))).toBe('needs_override');
    // Changed while the limit allowed it: the change clears the approval (orders.ts), so none is left to carry.
    const d = await setup(LOW);
    const dOrder = await approvedOrder(d);
    await limit(d, HIGH);
    await run((ctx) => changeOrder(ctx, { id: dOrder, partyId: d.partyId, businessDate: DATE, notes: 'Changed',
      lines: [{ itemId: d.itemId, qty: q('2'), rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') }] }), d.maker);
    await limit(d, LOW);
    expect(await postDelivery(d, await draftDelivery(d, dOrder, '2'))).toBe('needs_override');
  });

  it('refuses an invoice at a lower rate or a deeper discount than the order the owner approved', async () => {
    // An order at 60% off is over the discount limit, so its approval covers that kind: a still lower price has the same kinds.
    const invoiceAt = async (price: { rate?: string; discountPercent?: string }) => {
      const a = await setup(LOW);
      const orderId = await approvedOrder(a, '2', '60');
      const deliveryId = await draftDelivery(a, orderId, '2');
      expect(await postDelivery(a, deliveryId)).toBe('ok');
      return postInvoice(a, await draftInvoice(a, deliveryId, '2', price));
    };
    expect(await invoiceAt({})).toBe('ok');
    expect(await invoiceAt({ rate: '40' })).toBe('needs_override');
    expect(await invoiceAt({ discountPercent: '70' })).toBe('needs_override');
  });

  it('keeps a price-only approval through two part deliveries and their invoice', async () => {
    // 42.00 owed against a limit of 50.00: the order's own delivered-not-invoiced parts must not count twice (21.00 + 42.00).
    const a = await setup('50');
    const orderId = await approvedOrder(a, '2', '60');
    const [first, second] = [await draftDelivery(a, orderId, '1'), await draftDelivery(a, orderId, '1')];
    expect([await postDelivery(a, first), await postDelivery(a, second), await postInvoice(a, await draftInvoice(a, first, '1'))]).toEqual(['ok', 'ok', 'ok']);
  });

  it('refuses an invoice of deliveries of two orders', async () => {
    const a = await setup(LOW);
    const [one, two] = [await approvedOrder(a), await approvedOrder(a)];
    // Each delivered alone it would be covered; one invoice of both asks for its own override.
    await limit(a, HIGH);
    const [d1, d2] = [await draftDelivery(a, one, '2'), await draftDelivery(a, two, '2')];
    expect([await postDelivery(a, d1), await postDelivery(a, d2)]).toEqual(['ok', 'ok']);
    await limit(a, LOW);
    const invoiceId = await run(async (ctx) => {
      const lines = await Promise.all([d1, d2].map(async (id) => (await getDeliveryById(ctx, { id })).lines[0]?.id ?? ''));
      return (await addInvoice(ctx, { partyId: a.partyId, businessDate: DATE, notes: null, shipTo: null,
        lines: lines.map((deliveryLineId) => ({ deliveryLineId, qty: q('2'), rate: unitPriceString().parse('50') })) })).id;
    }, a.maker);
    expect(await postInvoice(a, invoiceId)).toBe('needs_override');
  });

  it('lets only one of two orders\' deliveries through when posted at the same moment and both are approved at the same figure', async () => {
    const a = await setup(LOW);
    // Both approved while nothing was delivered: each at 105.00. Together they'd take the party to 210.00.
    const one = await approvedOrder(a);
    const two = await approvedOrder(a);
    const [d1, d2] = [await draftDelivery(a, one, '2'), await draftDelivery(a, two, '2')];
    const results = await Promise.all([postDelivery(a, d1), postDelivery(a, d2)]);
    expect(results.sort()).toEqual(['needs_override', 'ok']);
  });
});
