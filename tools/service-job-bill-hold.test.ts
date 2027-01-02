// RAD-231 (ADR-011 §6, §9) on a real PostgreSQL, as the runtime login: a job's bill that needs an approval is held, approved by someone else, and completed
// from the job, or dropped. While it is held the job refuses its other moves and the counter's routes refuse its order. Dates are today's, as the bill's own are.
import { randomUUID } from 'node:crypto';
import { type In, moneyString, quantityString, unitPriceString } from '@radcore/lib-common';
import { openFinancialYear } from '@radcore/lib-accounts';
import { changeOrder, completeBillNow, confirmOrderNow, dropOrder, getOrderById, heldBillsPage, orderOverride } from '@radcore/lib-sales';
import { decideApproval, Settings, today, type Principal } from '@radcore/lib-platform';
import { answerEstimateNow, fitPart, jobByLink, jobEstimate, jobSupply, jobWork, notWorthRepairing, reopen, repairDone, setEstimate, shareJobLink } from '@radcore/lib-service';
import { addPlace } from '@radcore/lib-stock';
import { cancelJob, changeEstimate, completeJobBill, dropBill, handBackRepaired, handBackUnrepaired, holdBill, sendBackToRepair, sendEstimate } from '@radcore/lib-service/contract';
import { describe, expect, it } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { person, superUrl, tag, url, viaRoute, serviceWorld } from './service-world.ts';


it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the job bill tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('holding a job’s bill', { timeout: 60_000 }, () => {
  const { su, run, code, sys, repairJob } = serviceWorld();
  /** A repaired job, ready, its part fitted into the bay and priced on its party's list, with the settings and a counter who may bill. */
  async function readyToBill(estimated = 2) {
    const made = await repairJob();
    const { id, tech, fitting } = made;
    const store = await run(async (ctx) => {
      await openFinancialYear(ctx, '2026-11-15');
      return (await addPlace(ctx, { code: `S${tag()}`, name: `Parts ${tag()}`, kind: 'stores', partyId: null })).id;
    }, person(['locations:write']));
    const bay = await run(async (ctx) => (await addPlace(ctx, { code: `B${tag()}`, name: `Bay ${tag()}`, kind: 'service_bay', partyId: null })).id, person(['locations:write']));
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-11-15', ins: [{ itemId: fitting, locationId: store,
      qty: quantityString().parse('5'), rate: unitPriceString().parse('100'), batches: [{ batchNo: 'B1', qty: quantityString().parse('5') }] }] }));
    const settings = new Settings([{ key: 'service.parts_place', value: store }, { key: 'service.bay', value: bay }]);
    await run((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }), tech, settings);
    const partyId = (await sys('select party_id from radcore.jobs, p where id = $1', [id])).rows[0]?.party_id as string;
    await priceListFrom(su, today(), { [fitting]: '150' }, { partyId });
    const counter = person(['jobs:read', 'jobs:hand_back', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'invoices:cancel', 'parties:write', 'cost:read', 'receivables:read']);
    return { ...made, bay, settings, partyId, counter, estimated };
  }
  const cash = (n: string) => [{ method: 'cash' as const, amount: moneyString().parse(n) }];
  const ON = () => today();

  /** Someone else who may approve an override, made well before any request (decideApproval refuses an approver newer than it). */
  async function boss(): Promise<Principal> {
    const { rows } = await sys(`insert into radcore.users (email, display_name, role) select $1, 'Approver', 'owner' from p returning id`, [`job-bill-${randomUUID()}@example.test`]);
    return { kind: 'user', userId: rows[0].id as string, permissions: ['sales:override', 'sales:read'], role: 'owner' };
  }
  /** A ready job whose customer has no credit, so a bill left unpaid needs an approval; its bill held with nothing paid. */
  async function held(outcome: 'repaired' | 'not_repaired' = 'repaired', payments: In<typeof holdBill>['payments'] = []) {
    const made = await readyToBill();
    const approver = await boss();
    await sys('update radcore.jobs set status = $2, outcome = $3 from p where id = $1', [made.id, 'ready', outcome]);
    const asked = await run((ctx) => viaRoute(holdBill, ctx, { id: made.id, businessDate: ON(), payments }), made.counter, made.settings);
    const decide = (decision: 'approve' | 'reject') => run((ctx) => decideApproval(ctx, orderOverride, asked.approvalId,
      decision === 'approve' ? { decision, versionHash: asked.versionHash } : { decision, reason: 'Too much owed' }), approver, made.settings);
    const bill = async () => (await run((ctx) => jobWork(ctx, { id: made.id }), made.counter, made.settings)).bill;
    const ids = async () => (await sys('select order_id, delivery_id, status from radcore.jobs, p where id = $1', [made.id])).rows[0] as { order_id: string | null; delivery_id: string | null; status: string };
    return { ...made, asked, decide, bill, ids };
  }
  const complete = (h: { id: string; counter: Principal; settings: Settings }) => run((ctx) => viaRoute(completeJobBill, ctx, { id: h.id, businessDate: ON(), approvalCodes: [] }), h.counter, h.settings);

  it('takes an approved part that is not wanted off the estimate and bills the rest', async () => {
    const made = await repairJob();
    const { id, tech, head, fitting, any } = made;
    await sys(`insert into radcore.estimate_lines (estimate_id, line_no, kind, item_id, quantity, rate, warranty)
      select id, 2, 'part', $2, 1, '50', false from radcore.estimates, p where job_id = $1`, [id, any]);
    const store = await run(async (ctx) => {
      await openFinancialYear(ctx, '2026-11-15');
      return (await addPlace(ctx, { code: `S${tag()}`, name: `Parts ${tag()}`, kind: 'stores', partyId: null })).id;
    }, person(['locations:write']));
    const bay = await run(async (ctx) => (await addPlace(ctx, { code: `B${tag()}`, name: `Bay ${tag()}`, kind: 'service_bay', partyId: null })).id, person(['locations:write']));
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-11-15', ins: [{ itemId: fitting, locationId: store,
      qty: quantityString().parse('5'), rate: unitPriceString().parse('100'), batches: [{ batchNo: 'B1', qty: quantityString().parse('5') }] }] }));
    const settings = new Settings([{ key: 'service.parts_place', value: store }, { key: 'service.bay', value: bay }]);
    await run((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }), tech, settings);
    expect(await code(run((ctx) => repairDone(ctx, { id }), tech))).toBe('parts_not_fitted');
    await run((ctx) => viaRoute(changeEstimate, ctx, { id, reason: 'The second part is not needed' }), tech);
    const price = (itemId: string, count: number) => run((ctx) => setEstimate(ctx, { id, lines: [{ kind: 'part', itemId, count, rate: '150' as never }] }), head);
    const send = () => run((ctx) => viaRoute(sendEstimate, ctx, { id }), head);
    // The fitted part can't leave the estimate or change its quantity, and stays priceable once the catalog switches it off.
    await price(any, 1);
    expect(await code(send())).toBe('fitted_part_changed');
    await price(fitting, 1);
    expect(await code(send())).toBe('fitted_part_changed');
    await sys('update radcore.service_parts set active = false from p where item_id = $1', [fitting]);
    await price(fitting, 2);
    await send();
    await run((ctx) => answerEstimateNow(ctx, { id, version: 2, how: 'phone', answer: { result: 'approved' } }), head);
    // One approved version, so nothing counts it twice.
    expect((await sys(`select version from radcore.estimates, p where job_id = $1 and status = 'approved'`, [id])).rows).toEqual([{ version: 2 }]);
    await run((ctx) => repairDone(ctx, { id }), tech);
    const partyId = (await sys('select party_id from radcore.jobs, p where id = $1', [id])).rows[0]?.party_id as string;
    await priceListFrom(su, today(), { [fitting]: '150' }, { partyId });
    const counter = person(['jobs:read', 'jobs:hand_back', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'parties:write', 'cost:read', 'receivables:read']);
    const bill = await run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings);
    expect(bill.total).toBe('354.00');
  });

  /** The job's estimate priced, sent and answered by phone. */
  async function answered(id: string, head: Principal, version: number, lines: { itemId: string; count: number; rate: string }[], answer: Parameters<typeof answerEstimateNow>[1]['answer']) {
    await run((ctx) => setEstimate(ctx, { id, lines: lines.map((l) => ({ kind: 'part' as const, ...l, rate: l.rate as never })) }), head);
    await run((ctx) => viaRoute(sendEstimate, ctx, { id }), head);
    await run((ctx) => answerEstimateNow(ctx, { id, version, how: 'phone', answer }), head);
  }

  it('bills the fitted part at the rate last approved when a changed estimate is declined', async () => {
    const { id, tech, head, fitting, counter, settings } = await readyToBill();
    await run((ctx) => viaRoute(changeEstimate, ctx, { id, reason: 'Dearer part' }), tech);
    await answered(id, head, 2, [{ itemId: fitting, count: 2, rate: '200' }], { result: 'declined', reason: 'Too much' });
    expect((await run((ctx) => jobEstimate(ctx, { id }), head)).approvedStill).toBe('354.00');
    // The customer's link says the same amount as the Estimate tab.
    const { id: linkId } = await run((ctx) => shareJobLink(ctx, { id }), person(['jobs:read', 'jobs:share']));
    const holder: Principal = { kind: 'link', linkId, action: 'service.track', recordId: id, permissions: [] };
    expect((await run((ctx) => jobByLink(ctx), holder)).approvedStill).toBe('354.00');
    const done = await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings);
    expect((await sys('select total::text from radcore.invoices, p where id = $1', [done.invoice?.id])).rows).toEqual([{ total: '354.00' }]);
    // Once billed, the tab and the link still name what was billed, not only the declined total.
    expect((await run((ctx) => jobEstimate(ctx, { id }), head)).approvedStill).toBe('354.00');
    expect((await run((ctx) => jobByLink(ctx), holder)).approvedStill).toBe('354.00');
  });

  it('names the approved amount beside a changed estimate that was never sent', async () => {
    const { id, tech, head, fitting } = await readyToBill();
    await run((ctx) => viaRoute(changeEstimate, ctx, { id, reason: 'Dearer part' }), tech);
    await run((ctx) => setEstimate(ctx, { id, lines: [{ kind: 'part', itemId: fitting, count: 2, rate: '200' as never }] }), head);
    await run((ctx) => notWorthRepairing(ctx, { id, reason: 'Beyond repair' }), head);
    await run((ctx) => viaRoute(sendBackToRepair, ctx, { id, reason: 'Go on as agreed' }), tech);
    expect((await run((ctx) => jobEstimate(ctx, { id }), head)).approvedStill).toBe('354.00');
  });

  it('says there is nothing to pay when a changed estimate is declined with nothing fitted', async () => {
    const { id, tech, head, fitting } = await repairJob();
    await run((ctx) => viaRoute(changeEstimate, ctx, { id, reason: 'Dearer part' }), tech);
    await answered(id, head, 2, [{ itemId: fitting, count: 2, rate: '200' }], { result: 'declined', reason: 'Too much' });
    expect((await run((ctx) => jobEstimate(ctx, { id }), head)).approvedStill).toBe('0.00');
  });

  it('does not ask for a part billed before a return when the reopened job’s estimate changes again', async () => {
    const { id, tech, head, any, counter, settings } = await readyToBill();
    await sys("update radcore.jobs set status = 'ready', outcome = 'not_repaired' from p where id = $1", [id]);
    await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings);
    await run((ctx) => reopen(ctx, { id, reason: 'Came back' }), person(['jobs:cancel', 'jobs:read']));
    await answered(id, head, 2, [{ itemId: any, count: 1, rate: '50' }], { result: 'approved' });
    await run((ctx) => viaRoute(changeEstimate, ctx, { id, reason: 'Another one needed' }), tech);
    await answered(id, head, 3, [{ itemId: any, count: 2, rate: '50' }], { result: 'approved' });
  });

  it('bills a part once when the reopened job is not worth repairing, and drops it from what is fitted', async () => {
    const { id, tech, head, fitting, counter, settings } = await readyToBill();
    await sys("update radcore.jobs set status = 'ready', outcome = 'not_repaired' from p where id = $1", [id]);
    await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings);
    await run((ctx) => reopen(ctx, { id, reason: 'Came back' }), person(['jobs:cancel', 'jobs:read']));
    await run((ctx) => notWorthRepairing(ctx, { id, reason: 'Beyond repair' }), head);
    const again = await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, businessDate: ON(), payments: [] }), counter, settings);
    expect(again.invoice).toBeNull();
    expect((await run((ctx) => jobSupply(ctx, { id }), tech)).fit).toMatchObject([{ itemId: fitting, fitted: false }]);
  });

  it('asks for the last approved amount after a changed estimate is declined and the job is repaired after all', async () => {
    const { id, tech, head, fitting, counter, settings } = await readyToBill();
    await run((ctx) => viaRoute(changeEstimate, ctx, { id, reason: 'Dearer part' }), tech);
    await answered(id, head, 2, [{ itemId: fitting, count: 2, rate: '200' }], { result: 'declined', reason: 'Too much' });
    await run((ctx) => viaRoute(sendBackToRepair, ctx, { id, reason: 'Go on as agreed' }), tech);
    await run((ctx) => repairDone(ctx, { id }), tech);
    expect((await run((ctx) => jobEstimate(ctx, { id }), head)).amountDue).toBe('354.00');
    await run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings);
  });

  it('asks for approval on a bill the customer has no credit for, and completes it once someone else approves', async () => {
    const h = await held();
    expect(h.asked.status).toBe('pending_override');
    expect(await h.ids()).toEqual({ order_id: h.asked.orderId, delivery_id: null, status: 'ready' });
    expect(await h.bill()).toEqual({ orderId: h.asked.orderId, state: 'waiting', cards: 0 });
    // The job refuses every other move while its bill is held, and a second hold.
    const pay = cash('354');
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id: h.id, businessDate: ON(), payments: pay }), h.counter, h.settings))).toBe('bill_held');
    expect(await code(run((ctx) => viaRoute(holdBill, ctx, { id: h.id, businessDate: ON(), payments: [] }), h.counter, h.settings))).toBe('bill_held');
    expect(await code(run((ctx) => viaRoute(sendBackToRepair, ctx, { id: h.id, reason: 'Failed' }), h.tech))).toBe('bill_held');
    expect(await code(run((ctx) => viaRoute(cancelJob, ctx, { id: h.id, reason: 'Left' }), person(['jobs:cancel', 'jobs:read'])))).toBe('bill_held');
    // The counter's routes can't finish or delete it, and its held list leaves it out.
    expect(await code(run((ctx) => completeBillNow(ctx, { orderId: h.asked.orderId, businessDate: ON(), approvalCodes: [] }), h.counter, h.settings))).toBe('use_job');
    expect(await code(run((ctx) => dropOrder(ctx, { id: h.asked.orderId }), h.counter))).toBe('use_job');
    expect((await run((ctx) => heldBillsPage(ctx, { limit: 100, filter: {} }), h.counter)).items.map((i) => i.orderId)).not.toContain(h.asked.orderId);
    // The order says it is a job's bill (the approver is shown so), and neither confirming nor changing it there is allowed.
    expect((await run((ctx) => getOrderById(ctx, { id: h.asked.orderId }), h.counter)).fromJob).toBe(true);
    expect(await code(run((ctx) => confirmOrderNow(ctx, { id: h.asked.orderId }), h.counter))).toBe('quick_bill_held');
    const lines = (await run((ctx) => getOrderById(ctx, { id: h.asked.orderId }), h.counter)).lines.map((l) => ({ itemId: l.itemId, qty: l.qty, rate: l.rate, discountPercent: l.discountPercent }));
    expect(await code(run((ctx) => changeOrder(ctx, { id: h.asked.orderId, partyId: h.partyId, businessDate: ON(), notes: null, lines: lines as never }), h.counter))).toBe('quick_bill_held');
    // Not before it is approved, and not by the one who asked.
    expect(await code(complete(h))).toBe('needs_override');
    expect(await code(run((ctx) => decideApproval(ctx, orderOverride, h.asked.approvalId, { decision: 'approve', versionHash: h.asked.versionHash }), h.counter, h.settings))).not.toBe('ok');
    await h.decide('approve');
    expect(await h.bill()).toEqual({ orderId: h.asked.orderId, state: 'approved', cards: 0 });
    // Two people completing at once: one wins, the other finds the job handed back.
    const both = await Promise.all([code(complete(h)), code(complete(h))]);
    expect(both.toSorted()).toEqual(['ok', 'wrong_status']);
    expect(await h.ids()).toMatchObject({ order_id: h.asked.orderId, status: 'handed_back' });
    expect((await h.ids()).delivery_id).not.toBeNull();
    expect((await sys(`select count(*)::int as n from radcore.invoice_lines il join radcore.delivery_lines dl on dl.id = il.delivery_line_id
      join radcore.jobs j on j.delivery_id = dl.delivery_id, p where j.id = $1`, [h.id])).rows[0].n).toBeGreaterThan(0);
    expect(await h.bill()).toBeNull();
  });

  it('drops a bill that was turned down, and bills the job another way; a drop needs a held bill', async () => {
    const h = await held();
    await h.decide('reject');
    expect(await h.bill()).toEqual({ orderId: h.asked.orderId, state: 'rejected', cards: 0 });
    expect(await code(complete(h))).toBe('needs_override');
    await run((ctx) => viaRoute(dropBill, ctx, { id: h.id }), h.counter, h.settings);
    expect(await h.ids()).toEqual({ order_id: null, delivery_id: null, status: 'ready' });
    expect((await sys('select count(*)::int as n from radcore.sales_orders, p where id = $1', [h.asked.orderId])).rows[0].n).toBe(0);
    expect(await h.bill()).toBeNull();
    expect(await code(run((ctx) => viaRoute(dropBill, ctx, { id: h.id }), h.counter, h.settings))).toBe('not_held');
    expect(await code(complete(h))).toBe('not_held');
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id: h.id, businessDate: ON(), payments: cash('354') }), h.counter, h.settings))).toBe('ok');
  });

  it('asks again when the balance grew since the approval: drop it and hold again', async () => {
    const h = await held();
    await h.decide('approve');
    // What the customer owed when it was approved is what it covers: a balance above that is refused by name.
    await sys("update radcore.sales_orders set override_after = '1.00' from p where id = $1", [h.asked.orderId]);
    expect(await code(complete(h))).toBe('version_changed');
    expect((await h.ids()).status).toBe('ready');
    await run((ctx) => viaRoute(dropBill, ctx, { id: h.id }), h.counter, h.settings);
    const again = await run((ctx) => viaRoute(holdBill, ctx, { id: h.id, businessDate: ON(), payments: [] }), h.counter, h.settings);
    expect(again.orderId).not.toBe(h.asked.orderId);
  });

  it('holds and completes the bill of a job handed back unrepaired, which ends returned', async () => {
    const h = await held('not_repaired');
    await h.decide('approve');
    const done = await complete(h);
    expect(done.invoice.id).toBeTruthy();
    expect(await h.ids()).toMatchObject({ order_id: h.asked.orderId, status: 'returned' });
  });

  it('holds the bill of a job reopened after it was billed, keeping the first bill when dropped', async () => {
    const made = await readyToBill();
    const { id, counter, settings, fitting } = made;
    const approver = await boss();
    // Billed unrepaired, paid in full, returned; then reopened, repaired and ready again, with its parts back in the bay.
    await sys("update radcore.jobs set status = 'ready', outcome = 'not_repaired' from p where id = $1", [id]);
    await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings);
    const first = (await sys('select order_id, delivery_id from radcore.jobs, p where id = $1', [id])).rows[0] as { order_id: string; delivery_id: string };
    await run((ctx) => reopen(ctx, { id, reason: 'Came back' }), person(['jobs:cancel', 'jobs:read']));
    // The part billed then has left with the device: it is fitted afresh.
    await sys("update radcore.jobs set status = 'repair', outcome = null from p where id = $1", [id]);
    await run((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }), made.tech, settings);
    await sys("update radcore.jobs set status = 'ready', outcome = 'repaired' from p where id = $1", [id]);
    const asked = await run((ctx) => viaRoute(holdBill, ctx, { id, businessDate: ON(), payments: [] }), counter, settings);
    const now = async () => (await sys('select order_id, delivery_id, status from radcore.jobs, p where id = $1', [id])).rows[0] as { order_id: string; delivery_id: string; status: string };
    expect(await now()).toEqual({ order_id: asked.orderId, delivery_id: first.delivery_id, status: 'ready' });
    // Held though it has a delivery: every other move is refused.
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings))).toBe('bill_held');
    expect(await code(run((ctx) => viaRoute(sendBackToRepair, ctx, { id, reason: 'Failed' }), made.tech))).toBe('bill_held');
    expect(await code(run((ctx) => viaRoute(cancelJob, ctx, { id, reason: 'Left' }), person(['jobs:cancel', 'jobs:read'])))).toBe('bill_held');
    expect(await code(run((ctx) => viaRoute(holdBill, ctx, { id, businessDate: ON(), payments: [] }), counter, settings))).toBe('bill_held');
    expect((await run((ctx) => jobWork(ctx, { id }), counter, settings)).bill).toEqual({ orderId: asked.orderId, state: 'waiting', cards: 0 });
    // Dropped: the first bill's order is back on the job.
    await run((ctx) => viaRoute(dropBill, ctx, { id }), counter, settings);
    expect(await now()).toEqual({ order_id: first.order_id, delivery_id: first.delivery_id, status: 'ready' });
    expect((await run((ctx) => jobWork(ctx, { id }), counter, settings)).bill).toBeNull();
    // Held again and approved, it completes: the job names the new bill.
    const again = await run((ctx) => viaRoute(holdBill, ctx, { id, businessDate: ON(), payments: [] }), counter, settings);
    await run((ctx) => decideApproval(ctx, orderOverride, again.approvalId, { decision: 'approve', versionHash: again.versionHash }), approver, settings);
    const done = await complete({ id, counter, settings });
    expect(done.order.id).toBe(again.orderId);
    expect(await now()).toEqual({ order_id: again.orderId, delivery_id: done.delivery.id, status: 'handed_back' });
    expect(done.delivery.id).not.toBe(first.delivery_id);
  });

  it('withdraws a waiting request when the bill is dropped, and lets nobody approve their own', async () => {
    const h = await held();
    const asker = { ...h.counter, permissions: [...h.counter.permissions, 'sales:override'] } as Principal;
    expect(await code(run((ctx) => decideApproval(ctx, orderOverride, h.asked.approvalId, { decision: 'approve', versionHash: h.asked.versionHash }), asker, h.settings))).toBe('own_request');
    await run((ctx) => viaRoute(dropBill, ctx, { id: h.id }), h.counter, h.settings);
    expect((await sys('select decided_at from radcore.approvals, p where id = $1', [h.asked.approvalId])).rows[0].decided_at).not.toBeNull();
    expect(await code(h.decide('approve'))).not.toBe('ok');
    expect((await h.ids()).order_id).toBeNull();
  });

  it('tells the one who may complete the bill how many card payments were planned, and nothing else of them', async () => {
    const h = await held('repaired', [{ method: 'cash', amount: moneyString().parse('100') }, { method: 'card', amount: moneyString().parse('50'), approvalCode: 'AUTH123' }]);
    const bill = await h.bill();
    expect(bill?.cards).toBe(1);
    expect(JSON.stringify(bill)).not.toContain('AUTH123');
  });

  it('opens the job for someone who may see only their own bills, with no order to act on', async () => {
    const h = await held('repaired', [{ method: 'card', amount: moneyString().parse('50'), approvalCode: 'AUTH9' }]);
    const reader = { ...person(['jobs:read', 'jobs:hand_back', 'invoices:write'], ['invoices:write']) };
    // The planned card is the holder's to know: this reader sees none.
    expect((await run((ctx) => jobWork(ctx, { id: h.id }), reader, h.settings)).bill).toEqual({ orderId: null, state: 'waiting', cards: 0 });
    expect((await h.bill())?.cards).toBe(1);
    expect((await h.bill())?.orderId).toBe(h.asked.orderId);
  });
});
