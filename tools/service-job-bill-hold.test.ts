// RAD-231 (ADR-011 §6, §9) on a real PostgreSQL, as the runtime login: a job's bill that needs an approval is held, approved by someone else, and completed
// from the job, or dropped. While it is held the job refuses its other moves and the counter's routes refuse its order. Dates are today's, as the bill's own are.
import { randomBytes, randomUUID } from 'node:crypto';
import { type Contract, type In, moneyString, type Out, PLATFORM_ERRORS, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { openFinancialYear } from '@radcore/lib-accounts';
import { changeOrder, completeBillNow, confirmOrderNow, dropOrder, getOrderById, heldBillsPage, orderOverride } from '@radcore/lib-sales';
import { AppError, decideApproval, Settings, today, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { diagnose, fitPart, jobWork, reopen, orderPart, sendEstimateNow, answerEstimateNow, setEstimate, setJobParts, takeIn } from '@radcore/lib-service';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import { cancelJob, completeJobBill, dropBill, handBackRepaired, handBackUnrepaired, holdBill, sendBackToRepair } from '@radcore/lib-service/contract';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import serviceRoutes from '../apps/api/src/routes/service.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the job bill tests must run, not skip');
});

/** A hand-back route's service as the handler runs it: what it answers must satisfy the contract's output, and what it refuses must be declared (else 500). */
async function viaRoute<C extends Contract>(contract: C, ctx: Ctx, input: In<C>): Promise<Out<C>> {
  const route = serviceRoutes.find((r) => r.contract === contract);
  if (route === undefined) throw new Error('route not registered');
  const declared = new Set([...Object.keys(PLATFORM_ERRORS), ...contract.errors, ...Object.keys(contract.dbErrors ?? {})]);
  let out: unknown;
  let failed: unknown;
  try {
    out = await route.service(ctx, input, { before: undefined });
  } catch (e) {
    failed = e;
  }
  expect(failed instanceof AppError ? declared.has(failed.code) : true).toBe(true);
  expect(failed === undefined ? contract.output.safeParse(out).success : true).toBe(true);
  if (failed !== undefined) throw failed;
  return out as Out<C>;
}

describe.skipIf(!url || !superUrl)('holding a job’s bill', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const desk = person(['jobs:read', 'jobs:intake']);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = desk, settings?: Settings) =>
    runInTransaction(db, WRITE, as, randomUUID(), (ctx) => fn(settings === undefined ? ctx : { ...ctx, settings }));
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const sys = (text: string, values: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const file = async (kind: string) => (await sys(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
    select $1, $2, 'f.png', 'image/png', 2048, 'ready' from p returning id`, [kind, `${kind}/${randomUUID()}`])).rows[0].id as string;

  /** A stock item, as a model or a part would be. */
  const item = (name: string) => run(async (ctx) => {
    const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
    const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
    await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('18'), source: 'Test', note: null, reason: 'Test' });
    return (await addItem(ctx, { sku: `D-${randomBytes(8).toString('hex').toUpperCase()}`, name: `${name} ${tag()}`, categoryId, hsn, unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false })).id;
  }, person(['items:write', 'gst:write']));
  const type = async (lines: string[]) => {
    const id = (await sys('insert into radcore.product_types (name) select $1 from p returning id', [`Type ${tag()}`])).rows[0].id as string;
    for (const [n, text] of lines.entries()) await sys('insert into radcore.checklist_items (product_type_id, position, text) select $1, $2, $3 from p', [id, n + 1, text]);
    return id;
  };
  const model = async (typeId: string) => {
    const id = await item('Unicycle');
    await sys('insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, 12 from p', [id, typeId]);
    return id;
  };
  const part = async (typeId: string, fits: string[]) => {
    const id = await item('Part');
    await sys('insert into radcore.service_parts (item_id, product_type_id) select $1, $2 from p', [id, typeId]);
    for (const m of fits) await sys('insert into radcore.service_part_fits (part_id, model_id) select $1, $2 from p', [id, m]);
    return id;
  };

  /** A job in diagnosis of a model of a type with a 3-line checklist, assigned to a technician (as W3 will). */
  async function job(bare = false) {
    const typeId = await type(['Battery', 'Motor', 'Tyre']);
    const itemId = await model(typeId);
    const fitting = await part(typeId, [itemId]);
    const other = await part(typeId, [await model(typeId)]);
    const any = await part(typeId, []);
    const { id } = await run(async (ctx) => takeIn(ctx, {
      partyId: null, customer: { phone: `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`, name: 'Ravi Kumar', email: null,
        pincode: null, city: null }, itemId: bare ? null : itemId, modelText: bare ? 'Mystery' : null, productTypeId: bare ? typeId : null, serialNo: null, colour: null, issue: 'Wobbles', note: null,
      itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await file('job_signature'),
      receiverSignatureId: await file('job_signature') }));
    const tech = person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work']);
    await sys('update radcore.jobs set technician_id = $1 from p where id = $2', [`user:${(tech as { userId: string }).userId}`, id]);
    return { id, typeId, tech, fitting, other, any };
  }

  /** A job in repair: diagnosed with a part picked, priced by the service head at ₹150 and approved by phone. */
  async function repairJob(open?: { itemId?: string }) {
    const made = await job();
    await run((ctx) => setJobParts(ctx, { id: made.id, parts: [{ itemId: made.fitting, count: 2 }] }), made.tech);
    if (open !== undefined) await run((ctx) => orderPart(ctx, { id: made.id, itemId: made.fitting, count: 1, expectedOn: '2099-01-01' }), made.tech);
    await run((ctx) => diagnose(ctx, { id: made.id, note: 'Motor worn' }), made.tech);
    const head = person(['jobs:read', 'estimates:read', 'estimates:write']);
    await run((ctx) => setEstimate(ctx, { id: made.id, lines: [{ kind: 'part', itemId: made.fitting, count: 2, rate: '150' as never }] }), head);
    await run((ctx) => sendEstimateNow(ctx, { id: made.id }), head);
    await run((ctx) => answerEstimateNow(ctx, { id: made.id, version: 1, how: 'phone', answer: { result: 'approved' } }), head);
    return { ...made, head };
  }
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
    const { id, counter, settings, bay, fitting } = made;
    const approver = await boss();
    // Billed unrepaired, paid in full, returned; then reopened, repaired and ready again, with its parts back in the bay.
    await sys("update radcore.jobs set status = 'ready', outcome = 'not_repaired' from p where id = $1", [id]);
    await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings);
    const first = (await sys('select order_id, delivery_id from radcore.jobs, p where id = $1', [id])).rows[0] as { order_id: string; delivery_id: string };
    await run((ctx) => reopen(ctx, { id, reason: 'Came back' }), person(['jobs:cancel', 'jobs:read']));
    await sys("update radcore.jobs set status = 'ready', outcome = 'repaired' from p where id = $1", [id]);
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-11-15', ins: [{ itemId: fitting, locationId: bay,
      qty: quantityString().parse('2'), rate: unitPriceString().parse('100'), batches: [{ batchNo: 'B1', qty: quantityString().parse('2') }] }] }));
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
