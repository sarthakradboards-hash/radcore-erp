// RAD-185 (M6-W6; ADR-011 §2, §6, §9) on a real PostgreSQL, as the runtime login: parts on order and fitted. An order with its
// expected date moves a job in repair to parts; the last receipt (or cancel) sends it back; an approval with an order open waits
// in parts; resuming by hand works; a part of the approved estimate is fitted by a stock transfer from the parts store into the
// service bay, once, and a fitted part is never deleted; the bay is closed to plain transfers. Dates are fixed past or far
// future days, so no test reads the run date (RC-156).
import { randomBytes, randomUUID } from 'node:crypto';
import { type Contract, type In, moneyString, type Out, PLATFORM_ERRORS, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { openFinancialYear, setCreditTerms } from '@radcore/lib-accounts';
import { addInvoice, cancelInvoiceNow } from '@radcore/lib-sales';
import { AppError, Settings, today, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  answerEstimateNow, blockedOnParts, jobDashboard, jobRegister, jobRevenue, cancelPartOrder, diagnose, fitPart, jobById, jobSupply, orderPart, receivePart, resumeRepair, sendEstimateNow,
  cancel as cancelJob, setEstimate, setJobParts, settings as serviceSettings, takeIn,
} from '@radcore/lib-service';
import { addCategory, addItem, addPlace, addTransfer, cancelTransferNow, requalifyTransfer } from '@radcore/lib-stock';
import { billJobAgain, viewJobLink, viewJobReceipts, getJobDashboard, getJobRevenue, handBackRepaired, handBackUnrepaired, listJobRegister } from '@radcore/lib-service/contract';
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
const LATE = '2026-01-01';
const SOON = '2099-01-01';

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the parts tests must run, not skip');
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

describe.skipIf(!url || !superUrl)('parts on order and fitted', { timeout: 60_000 }, () => {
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
    if (open !== undefined) await run((ctx) => orderPart(ctx, { id: made.id, itemId: made.fitting, count: 1, expectedOn: SOON }), made.tech);
    await run((ctx) => diagnose(ctx, { id: made.id, note: 'Motor worn' }), made.tech);
    const head = person(['jobs:read', 'estimates:read', 'estimates:write']);
    await run((ctx) => setEstimate(ctx, { id: made.id, lines: [{ kind: 'part', itemId: made.fitting, count: 2, rate: '150' as never }] }), head);
    await run((ctx) => sendEstimateNow(ctx, { id: made.id }), head);
    await run((ctx) => answerEstimateNow(ctx, { id: made.id, version: 1, how: 'phone', answer: { result: 'approved' } }), head);
    return { ...made, head };
  }
  const statusOf = async (id: string, as: Principal) => (await run((ctx) => jobById(ctx, { id }), as)).status;

  it('moves a job in repair to parts on an order, and back when the last order is received or cancelled', async () => {
    const { id, tech, fitting, any } = await repairJob();
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, tech);
    expect(await statusOf(id, tech)).toBe('repair');
    expect(await code(as((ctx) => orderPart(ctx, { id, itemId: randomUUID(), count: 1, expectedOn: null })))).toBe('not_a_part');
    const first = await as((ctx) => orderPart(ctx, { id, itemId: fitting, count: 2, expectedOn: LATE }));
    const second = await as((ctx) => orderPart(ctx, { id, itemId: any, count: 1, expectedOn: SOON }));
    expect(await statusOf(id, tech)).toBe('parts');
    const supply = await as((ctx) => jobSupply(ctx, { id }));
    expect(supply.orders.map((o) => [o.itemId, o.count, o.status, o.late]).toSorted()).toEqual([[fitting, 2, 'on_order', true], [any, 1, 'on_order', false]].toSorted());
    const blocked = (await as((ctx) => blockedOnParts(ctx))).jobs.find((j) => j.id === id);
    expect(blocked).toMatchObject({ late: true });
    expect(blocked?.orders).toHaveLength(2);
    await as((ctx) => receivePart(ctx, { id, orderId: first.id }));
    expect(await statusOf(id, tech)).toBe('parts');
    expect(await code(as((ctx) => receivePart(ctx, { id, orderId: first.id })))).toBe('wrong_status');
    await as((ctx) => cancelPartOrder(ctx, { id, orderId: second.id }));
    expect(await statusOf(id, tech)).toBe('repair');
    expect((await as((ctx) => blockedOnParts(ctx))).jobs.some((j) => j.id === id)).toBe(false);
    // By hand: ordering again then resuming leaves the order open.
    await as((ctx) => orderPart(ctx, { id, itemId: fitting, count: 1, expectedOn: null }));
    await as((ctx) => resumeRepair(ctx, { id }));
    expect(await statusOf(id, tech)).toBe('repair');
    expect(await code(as((ctx) => resumeRepair(ctx, { id })))).toBe('wrong_status');
    // Another technician can't touch it.
    expect(await code(run((ctx) => orderPart(ctx, { id, itemId: fitting, count: 1, expectedOn: null }), person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work'])))).toBe('not_found');
  });

  it('sends an approval to parts while a part is still on order', async () => {
    const { id, tech } = await repairJob({});
    expect(await statusOf(id, tech)).toBe('parts');
  });

  it('fits a part of the approved estimate from the parts store into the bay, once, and never deletes it', async () => {
    const { id, tech, fitting, any } = await repairJob();
    const store = await run(async (ctx) => {
      await openFinancialYear(ctx, '2026-11-15');
      return (await addPlace(ctx, { code: `S${tag()}`, name: `Parts ${tag()}`, kind: 'stores', partyId: null })).id;
    }, person(['locations:write']));
    const bay = await run(async (ctx) => (await addPlace(ctx, { code: `B${tag()}`, name: `Bay ${tag()}`, kind: 'service_bay', partyId: null })).id, person(['locations:write']));
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-11-15', ins: [{ itemId: fitting, locationId: store,
      qty: quantityString().parse('5'), rate: unitPriceString().parse('100'), batches: [{ batchNo: 'B1', qty: quantityString().parse('5') }] }] }));
    const settings = new Settings([{ key: 'service.parts_place', value: store }, { key: 'service.bay', value: bay }]);
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, tech, settings);
    expect(await code(run((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }), tech))).toBe('places_not_set');
    expect(await code(as((ctx) => fitPart(ctx, { id, itemId: any, batches: [], serials: [] })))).toBe('not_approved');
    // The setting itself refuses a place of another kind, and accepts a bay.
    const bayCheck = serviceSettings.find((d) => d.key === 'service.bay')?.check;
    expect([await run(async (ctx) => await bayCheck?.(ctx, store)), await run(async (ctx) => await bayCheck?.(ctx, bay))]).toEqual(['Choose a place of kind Service bay', null]);
    // A bay setting that names an ordinary place moves nothing.
    const wrong = new Settings([{ key: 'service.parts_place', value: store }, { key: 'service.bay', value: store }]);
    expect(await code(run((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }), tech, wrong))).toBe('places_not_set');
    const fitted = await as((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }));
    expect(fitted.number.startsWith('ST/')).toBe(true);
    const at = async (place: string) => (await pool.query<{ q: string }>(`select coalesce(sum(case direction when 'in' then qty when 'out' then -qty else 0 end), 0)::numeric(18, 0)::text as q
      from radcore.stock_movements where item_id = $1 and location_id = $2`, [fitting, place])).rows[0]?.q;
    expect([await at(store), await at(bay)]).toEqual(['3', '2']);
    expect(await code(as((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] })))).toBe('already_fitted');
    expect((await as((ctx) => jobSupply(ctx, { id }))).fit).toMatchObject([{ itemId: fitting, count: 2, fitted: true }]);
    // More work found sends the job back to quote, where parts can be rewritten, but the fitted one stays.
    await sys('update radcore.jobs set status = $1 from p where id = $2', ['quote', id]);
    await as((ctx) => setJobParts(ctx, { id, parts: [] }));
    expect((await sys('select transfer_id from radcore.job_parts, p where job_id = $1 and item_id = $2', [id, fitting])).rows[0]?.transfer_id).toBeTruthy();
    // The bay takes nothing but a job's fitting: a plain transfer in is refused, and the fitting has no plain cancel.
    const mover = person(['stock:move', 'stock:read']);
    expect(await code(run((ctx) => addTransfer(ctx, { fromId: store, toId: bay, businessDate: '2026-11-15', reason: 'Sneak',
      lines: [{ itemId: fitting, qty: quantityString().parse('1'), batches: [], serials: [] }] }), mover))).toBe('use_job');
    // A job with a fitted part can't be cancelled.
    expect(await code(run((ctx) => cancelJob(ctx, { id, reason: 'Customer left' }), person(['jobs:cancel', 'jobs:read'])))).toBe('parts_fitted');
    // A re-inspection may not use the bay either.
    expect(await code(run((ctx) => requalifyTransfer(ctx, { fromId: store, toId: bay, businessDate: '2026-11-15', reason: 'Sneak', condition: 'used',
      lines: [{ itemId: fitting, qty: quantityString().parse('1'), batches: [], serials: [] }] }), person(['inward:qc', 'stock:read'])))).toBe('use_job');
    const transferId = (await sys('select transfer_id from radcore.job_parts, p where job_id = $1 and item_id = $2', [id, fitting])).rows[0]?.transfer_id as string;
    expect(await code(run((ctx) => cancelTransferNow(ctx, { id: transferId, businessDate: '2026-11-16', reason: 'Undo' }), mover))).toBe('use_job');
  });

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

  it('hands a repaired job back through its bill: the fitted parts from the bay at the approved rate, paid, and recorded on the job', async () => {
    const { id, fitting, bay, settings, counter, partyId } = await readyToBill();
    const pay = cash('354');
    const link: Principal = { kind: 'link', linkId: randomUUID(), action: 'service.track', recordId: id, permissions: [] };
    const due = () => run((ctx) => viaRoute(viewJobLink, ctx, { token: 'x'.repeat(43) as never }), link);
    // Not ready yet, and not handed back unrepaired while it was repaired.
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: pay }), counter, settings))).toBe('wrong_status');
    await sys("update radcore.jobs set status = 'ready', outcome = 'repaired' from p where id = $1", [id]);
    expect(await code(run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, payments: [] }), counter, settings))).toBe('was_repaired');
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: pay }), person(['jobs:read']), settings))).toBe('not_found');
    // A customer with no credit can't leave the bill unpaid: the credit check judges what's left.
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: [] }), counter, settings))).toBe('needs_override');
    // What the tracking page asks for is what the bill comes to, GST and all.
    const asked = (await due()).amountDue;
    const bill = await run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: pay }), counter, settings);
    expect([asked, bill.total, bill.paid, bill.left]).toEqual(['354.00', '354.00', '354.00', '0.00']);
    // The money views: a paid bill is "paid" on the register (to one who holds jobs:reports), owes nothing, and is in the revenue.
    const head = person(['jobs:read', 'jobs:reports']);
    const listed = (payment: 'paid' | 'unpaid') => run((ctx) => jobRegister(ctx, listJobRegister.input.parse({ filter: { payment }, limit: 100 })), head, settings);
    expect((await listed('paid')).items.map((j) => j.id)).toContain(id);
    expect((await listed('unpaid')).items.map((j) => j.id)).not.toContain(id);
    expect(await code(run((ctx) => jobRegister(ctx, listJobRegister.input.parse({ filter: { payment: 'paid' }, limit: 10 })), counter, settings))).toBe('forbidden');
    const revenue = getJobRevenue.output.parse(await run((ctx) => jobRevenue(ctx, {}), head, settings));
    expect(revenue.technicians.reduce((n, x) => n + x.jobs, 0)).toBeGreaterThanOrEqual(1);
    expect(revenue.models.reduce((n, x) => n + x.jobs, 0)).toBe(revenue.technicians.reduce((n, x) => n + x.jobs, 0));
    expect(revenue.categories.reduce((n, x) => n + x.jobs, 0)).toBe(revenue.models.reduce((n, x) => n + x.jobs, 0));
    expect(Number(revenue.total)).toBeGreaterThan(0);
    expect(await statusOf(id, counter)).toBe('handed_back');
    // The customer's link shows the payment receipt (number, date, amount), and nothing for a link to another action.
    const holder: Principal = { kind: 'link', linkId: randomUUID(), action: 'service.track', recordId: id, permissions: [] };
    expect((await run((ctx) => viaRoute(viewJobReceipts, ctx, { token: 'x'.repeat(43) as never }), holder)).receipts).toEqual([{ number: expect.any(String), businessDate: ON(), amount: '354.00' }]);
    expect(await code(run((ctx) => viaRoute(viewJobReceipts, ctx, { token: 'x'.repeat(43) as never }), { ...holder, action: 'sales.invoice_view' }))).toBe('not_found');
    const row = (await su.query(`select j.order_id, j.delivery_id, o.source, i.status as invoice, d.status as delivery from radcore.jobs j
      join radcore.sales_orders o on o.id = j.order_id join radcore.deliveries d on d.id = j.delivery_id
      join radcore.invoices i on i.id = $2 where j.id = $1`, [id, bill.invoice.id])).rows[0];
    expect(row).toMatchObject({ order_id: bill.order.id, delivery_id: bill.delivery.id, source: 'job', invoice: 'posted', delivery: 'posted' });
    const left = (await pool.query<{ q: string }>(`select coalesce(sum(case direction when 'in' then qty when 'out' then -qty else 0 end), 0)::numeric(18, 0)::text as q
      from radcore.stock_movements where item_id = $1 and location_id = $2`, [fitting, bay])).rows[0]?.q;
    expect(left).toBe('0');
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: pay }), counter, settings))).toBe('wrong_status');
    // The ordinary invoice route refuses the job's delivery, and Bill again waits for the live invoice to be cancelled.
    const line = (await su.query<{ id: string }>('select id from radcore.delivery_lines where delivery_id = $1', [bill.delivery.id])).rows[0]?.id ?? '';
    expect(await code(run((ctx) => addInvoice(ctx, { partyId, businessDate: ON(), notes: null, shipTo: null, lines: [{ deliveryLineId: line, qty: quantityString().parse('2') }] }), counter))).toBe('use_job');
    expect(await code(run((ctx) => viaRoute(billJobAgain, ctx, { id, businessDate: ON() }), counter, settings))).toBe('already_billed');
  });

  it('leaves a customer with credit to pay later, and bills the job again once its invoice is cancelled', async () => {
    const { id, partyId, settings, counter } = await readyToBill();
    await run((ctx) => setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: moneyString().parse('100000'), reason: 'Test' }), person(['parties:manage', 'parties:write']));
    await sys("update radcore.jobs set status = 'ready', outcome = 'repaired' from p where id = $1", [id]);
    const bill = await run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: [] }), counter, settings);
    expect([bill.paid, bill.left]).toEqual(['0.00', '354.00']);
    expect((await run((ctx) => viaRoute(viewJobReceipts, ctx, { token: 'x'.repeat(43) as never }), { kind: 'link', linkId: randomUUID(), action: 'service.track', recordId: id, permissions: [] })).receipts).toEqual([]);
    // Unpaid: on the dashboard's money (for jobs:reports only) with what is owed, and on the register's unpaid filter.
    const head = person(['jobs:read', 'jobs:reports']);
    const money = getJobDashboard.output.parse(await run(jobDashboard, head, settings)).money;
    expect(money?.unpaid.find((j) => j.id === id)).toMatchObject({ billed: '354.00', owed: '354.00' });
    expect(Number(money?.owed)).toBeGreaterThanOrEqual(354);
    expect(getJobDashboard.output.parse(await run(jobDashboard, person(['jobs:read']), settings)).money).toBeNull();
    const unpaid = await run((ctx) => jobRegister(ctx, listJobRegister.input.parse({ filter: { payment: 'unpaid' }, limit: 100 })), head, settings);
    expect(unpaid.items.map((j) => j.id)).toContain(id);
    expect(await code(run((ctx) => viaRoute(billJobAgain, ctx, { id, businessDate: ON() }), counter, settings))).toBe('already_billed');
    await run((ctx) => cancelInvoiceNow(ctx, { id: bill.invoice.id, businessDate: ON(), reason: 'Wrong rate' }), counter);
    const again = await run((ctx) => viaRoute(billJobAgain, ctx, { id, businessDate: ON() }), counter, settings);
    expect(again.total).toBe('354.00');
    expect(again.invoice.id).not.toBe(bill.invoice.id);
    expect(await code(run((ctx) => viaRoute(billJobAgain, ctx, { id, businessDate: ON() }), counter, settings))).toBe('already_billed');
  });

  // The architect on RAD-189: the workshop's money is shop-wide, so an `own` grant of jobs:reports is refused by the database.
  it('holds jobs:reports at all only: an own grant is refused', async () => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const refused = await c.query("insert into radcore.role_grants (role, permission, scope) values ('sales', 'jobs:reports', 'own')")
        .then(() => 'ok', (e: unknown) => (e as { constraint?: string }).constraint);
      expect(refused).toBe('ck_role_grants_scope');
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('refuses a hand-back when fewer parts were fitted than the estimate adds up to', async () => {
    const { id, settings, counter } = await readyToBill();
    await sys("update radcore.jobs set status = 'ready', outcome = 'repaired' from p where id = $1", [id]);
    await sys('update radcore.job_parts set quantity = 1 from p where job_id = $1', [id]);
    expect(await code(run((ctx) => viaRoute(handBackRepaired, ctx, { id, businessDate: ON(), payments: cash('354') }), counter, settings))).toBe('parts_not_fitted');
  });

  it('hands a job back unrepaired with its fitted parts billed, and with no bill when none were fitted', async () => {
    const { id, settings, counter, partyId } = await readyToBill();
    await run((ctx) => setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: moneyString().parse('100000'), reason: 'Test' }), person(['parties:manage', 'parties:write']));
    await sys("update radcore.jobs set status = 'ready', outcome = 'not_repaired' from p where id = $1", [id]);
    const done = await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id, businessDate: ON(), payments: [] }), counter, settings);
    expect(done.invoice).not.toBeNull();
    expect(await statusOf(id, counter)).toBe('returned');
    const bare = await repairJob();
    await sys("update radcore.jobs set status = 'ready', outcome = 'not_repaired' from p where id = $1", [bare.id]);
    expect((await run((ctx) => viaRoute(handBackUnrepaired, ctx, { id: bare.id, payments: [] }), counter, settings)).invoice).toBeNull();
  });
});
