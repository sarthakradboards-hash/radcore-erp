// RAD-135 (M3-29; the architect's ruling): an approval to go over a party's credit limit holds only for what the party
// would owe as it was judged. Each override's approval records that figure on its document (override_after, out of the
// hash); confirming the order, or posting the delivery or invoice, asks again (version_changed) once the party owes more,
// or when no figure was recorded. The same or a smaller figure goes through, and a raised limit moves nothing. Each test
// makes its own party, item and place, so the shuffled order doesn't matter.
import { recordPayment, systemAccountId } from '@radcore/lib-accounts';
import { unitPriceString } from '@radcore/lib-common';
import { decideApproval, listPendingApprovals, showApproval, type Ctx } from '@radcore/lib-platform';
import { addInvoice, askDeliveryOverride, askInvoiceOverride, askOrderOverride, changeInvoice, postInvoiceNow, confirmOrderNow, deliveryOverride, getDeliveryById, invoiceOverride, orderOverride } from '@radcore/lib-sales';
import { describe, expect, it } from 'vitest';
import { url, superUrl, DATE, LOW, HIGH, q, m, approvalWorld } from './approval-world.ts';

describe.skipIf(!url || !superUrl)('a credit override holds for its figure', () => {
  const { su, run, failure, setup, limit, order, draftDelivery, delivered, grow, postDelivery, postInvoice, newUser } = approvalWorld('override-after');
  type At = Awaited<ReturnType<typeof setup>>;
  const approved = async (at: At, ask: (ctx: Ctx, i: { id: string }) => Promise<{ id: string; versionHash: string }>,
    spec: Parameters<typeof decideApproval>[1], id: string) => {
    const request = await run((ctx) => ask(ctx, { id }), at.maker);
    await run((ctx) => decideApproval(ctx, spec, request.id, { decision: 'approve', versionHash: request.versionHash }), at.approver);
  };
  const confirm = (at: At, id: string) => failure(run((ctx) => confirmOrderNow(ctx, { id }), at.maker));
  const afterOf = async (table: string, id: string) =>
    (await su.query<{ after: string | null }>(`select override_after::text as after from radcore.${table} where id = $1`, [id])).rows[0]?.after;

  it('asks again at each stage once the party owes 5,000 more than when its override was approved', async () => {
    // The order: approved at 105.00 owed, then 5,250.00 more delivered elsewhere.
    const a = await setup(LOW);
    const orderId = await order(a, '2');
    await approved(a, askOrderOverride, orderOverride, orderId);
    expect(await afterOf('sales_orders', orderId)).toBe('105.00');
    await grow(a);
    expect(await confirm(a, orderId)).toBe('version_changed');
    // Asked and approved again, at what's owed now, it's confirmed.
    await approved(a, askOrderOverride, orderOverride, orderId);
    expect([await afterOf('sales_orders', orderId), await confirm(a, orderId)]).toEqual(['5355.00', 'ok']);

    // The delivery: its order confirmed under a high limit, the limit lowered, the delivery approved, then more owed.
    const d = await setup(HIGH);
    const dOrder = await order(d, '2');
    await run((ctx) => confirmOrderNow(ctx, { id: dOrder }), d.maker);
    await limit(d, LOW);
    const deliveryId = await draftDelivery(d, dOrder, '2');
    expect(await postDelivery(d, deliveryId)).toBe('needs_override');
    await approved(d, askDeliveryOverride, deliveryOverride, deliveryId);
    await grow(d);
    expect(await postDelivery(d, deliveryId)).toBe('version_changed');

    // The invoice: its delivery posted under a high limit, the limit lowered, the invoice approved, then more owed.
    const i = await setup(HIGH);
    const sent = await delivered(i, '2', LOW);
    const invoiceId = await run(async (ctx) => {
      const deliveryLineId = (await getDeliveryById(ctx, { id: sent.deliveryId })).lines[0]?.id ?? '';
      return (await addInvoice(ctx, { partyId: i.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId, qty: q('2'), rate: unitPriceString().parse('50') }] })).id;
    }, i.maker);
    expect(await postInvoice(i, invoiceId)).toBe('needs_override');
    await approved(i, askInvoiceOverride, invoiceOverride, invoiceId);
    await grow(i);
    expect(await postInvoice(i, invoiceId)).toBe('version_changed');
  });

  it('posts on an approval asked on the invoice’s date for someone who isn’t the Owner, until the draft is edited (D-089)', async () => {
    const asked = async () => {
      const at = await setup(HIGH);
      const sent = await delivered(at, '2', LOW);
      const draft = await run(async (ctx) => {
        const deliveryLineId = (await getDeliveryById(ctx, { id: sent.deliveryId })).lines[0]?.id ?? '';
        return { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId, qty: q('2'), rate: unitPriceString().parse('50') }] };
      }, at.maker);
      const { id } = await run((ctx) => addInvoice(ctx, draft), at.maker);
      const request = await run((ctx) => askInvoiceOverride(ctx, { id }), at.maker);
      // As though it was asked on the invoice's own date, of an approver who was already there.
      const c = await su.connect();
      try {
        // Past stamp_who_when, which keeps created_at as it was written.
        await c.query("begin; select set_config('app.principal', 'system:test', true); set local session_replication_role = replica");
        await c.query('update radcore.approvals set created_at = $2 where record_id = $1', [id, `${DATE}T06:00:00Z`]);
        await c.query('update radcore.users set created_at = $2 where id = $1', [at.approver.kind === 'user' ? at.approver.userId : '', '2026-11-01T06:00:00Z']);
        await c.query('commit');
      } finally {
        c.release();
      }
      // On a later day it's still listed, and approved.
      const waiting = await run((ctx) => listPendingApprovals(ctx, invoiceOverride, { limit: 200 }), at.approver);
      expect(waiting.items.map((i) => i.recordId)).toContain(id);
      await run((ctx) => decideApproval(ctx, invoiceOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), at.approver);
      const clerk = await newUser(['sales:read', 'sales:write', 'invoices:write']);
      return { id, draft, clerk };
    };
    const post = (x: Awaited<ReturnType<typeof asked>>) => failure(run((ctx) => postInvoiceNow(ctx, { id: x.id }), x.clerk));
    expect(await post(await asked())).toBe('ok');
    const edited = await asked();
    await run((ctx) => changeInvoice(ctx, { id: edited.id, ...edited.draft, notes: 'Changed' }), edited.clerk);
    expect(await post(edited)).toBe('backdate_owner_only');
  });

  it('says who and how much a waiting override is about, and the over-limit figure only with receivables:read (RAD-272)', async () => {
    const a = await setup(LOW);
    const orderId = await order(a, '2');
    const request = await run((ctx) => askOrderOverride(ctx, { id: orderId }), a.maker);
    const said = async (keys: string[]) => {
      const reader = { ...a.approver, permissions: ['sales:override', ...keys] };
      return (await run((ctx) => listPendingApprovals(ctx, orderOverride, { limit: 200 }), reader)).items.find((i) => i.recordId === orderId)?.about;
    };
    const about = await said(['sales:read', 'receivables:read']);
    expect(about).toMatchObject({ name: expect.any(String), date: DATE, amount: '105.00' });
    expect(about?.why).toContainEqual({ code: 'over_limit', amount: expect.stringMatching(/^\d+\.\d\d$/) });
    expect((await said(['sales:read']))?.why).toContainEqual({ code: 'over_limit', amount: null });
    expect(await said([])).toBeNull();
    // No part of what's hashed: the version holds what it did, so requests already waiting stay valid.
    const shown = await run((ctx) => showApproval(ctx, orderOverride, request.id), a.approver);
    expect(Object.keys(shown.version as object).sort()).toEqual(['figures', 'issues']);
  });

  it('says a customer with no credit has none, in the refusal and in the approvals row (K7)', async () => {
    const a = await setup('0');
    const orderId = await order(a, '2');
    const refused = await run((ctx) => confirmOrderNow(ctx, { id: orderId }), a.maker).catch((e: unknown) => e);
    expect((refused as { issues: { message: string }[] }).issues.map((i) => i.message)).toContain('This customer has no credit, and this sale would leave them owing');
    await run((ctx) => askOrderOverride(ctx, { id: orderId }), a.maker);
    const reader = { ...a.approver, permissions: ['sales:override', 'sales:read', 'receivables:read'] };
    const row = (await run((ctx) => listPendingApprovals(ctx, orderOverride, { limit: 200 }), reader)).items.find((i) => i.recordId === orderId);
    expect(row?.about?.why).toContainEqual({ code: 'no_credit', amount: '105.00' });
  });

  it('lets an approved order through at the same figure, and a delivery at a smaller one', async () => {
    const a = await setup(LOW);
    const orderId = await order(a, '2');
    await approved(a, askOrderOverride, orderOverride, orderId);
    expect(await confirm(a, orderId)).toBe('ok');

    const d = await setup(HIGH);
    const dOrder = await order(d, '2');
    await run((ctx) => confirmOrderNow(ctx, { id: dOrder }), d.maker);
    await limit(d, LOW);
    const deliveryId = await draftDelivery(d, dOrder, '2');
    await approved(d, askDeliveryOverride, deliveryOverride, deliveryId);
    // An advance of 1.00 leaves it owing 104.00: still over the limit, and less than approved.
    await run(async (ctx) => recordPayment(ctx, { kind: 'receipt', partyId: d.partyId, businessDate: DATE, amount: m('1'),
      accountId: await systemAccountId(ctx, 'cash') }));
    expect(await postDelivery(d, deliveryId)).toBe('ok');
  });

  // Q1: the approver approved what's owed, so a limit raised since, still short of it, lets no more through.
  it('keeps a raised limit from letting a larger figure through', async () => {
    const a = await setup(LOW);
    const orderId = await order(a, '2');
    await approved(a, askOrderOverride, orderOverride, orderId);
    await grow(a, '5300');
    expect(await confirm(a, orderId)).toBe('version_changed');
  });

  // An approval with over_limit and no figure (one approved before RAD-135) is asked again.
  it('asks again when an approved over_limit has no figure recorded', async () => {
    const a = await setup(LOW);
    const orderId = await order(a, '2');
    await approved(a, askOrderOverride, orderOverride, orderId);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.sales_orders set override_after = null from p where id = $1`, [orderId]);
    expect(await confirm(a, orderId)).toBe('version_changed');
  });
});
