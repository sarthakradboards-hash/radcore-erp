// RAD-112 (M3-08; ADR-007 §1–§4, §9; ADR-006 §4–§6, F5; RC-111, RC-125, RC-207) on a real PostgreSQL, as the runtime
// login: deliveries and delivery returns. A delivery of part of a confirmed order takes the goods out of the batch the
// person picked at the place's average, through Goods Delivered Not Invoiced, with its number drawn last; the last of
// the order closes it. A return puts goods back at their share of what they went out at, the last return of a line
// clearing it exactly. Credit is checked again at posting, and stops it until someone else approves an override. A
// serialised unit leaves with its `delivered` event and comes back with `delivery_returned`. Each test makes its own
// party, item and place, so the shuffled order doesn't matter.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, profitByBill, setCreditTerms } from '@radcore/lib-accounts';
import { dateString, dec, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, decideApproval, listPendingApprovals, saveSetting, Settings, today, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addDelivery, changeDelivery, addDeliveryReturn, addInvoice, postInvoiceNow, listDeliveryReturnsPage,
  addOrder, challanPrint, saveDeliveryCourier, cancelDeliveryNow, cancelDeliveryReturnNow, askDeliveryOverride,
  cancelOrderNow, changeOrder, closeOrderNow, confirmOrderNow, deliveryOverride, askOrderOverride,
  orderOverride, cancelInvoiceNow, dropDelivery, addCreditNote, askCreditNoteApproval, askUnitSwap, salesBy,
  creditNoteApprovalSpec, getInvoiceById, unitSwapSpec,
  getDeliveryById, getOrderById, listDeliveriesPage, listToInvoicePage, postDeliveryNow, postDeliveryReturnNow, salesDraftCounts,
} from '@radcore/lib-sales';
import { postDeliveryReturn } from '@radcore/lib-sales/contract';
import { checkBooks } from '@radcore/lib-service';
import { NEGATIVE_STOCK, postUnitEvents, addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { billOf } from '../packages/lib-sales/src/services/delivered.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156); the services bound dates by the real one.
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'deliveries:cancel', 'parties:write', 'parties:manage', 'items:write', 'locations:write',
  'cost:read', 'gst:write', 'invoices:write', 'invoices:cancel', 'credit_notes:write'];
const person = (ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope });
/** Posts invoices dated before today, which a person who isn't the Owner can't (D-089). */
const SYSTEM: Principal = { kind: 'system', name: 'test', permissions: [...KEYS, 'invoices:cancel', 'reports:read'] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);

describe.skipIf(!url || !superUrl)('deliveries and delivery returns', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const staff = person();
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const failure = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

  /** A customer with credit, an item (serialised or not) rated 5%, a store holding `stock` of it in batch B1 at `rate`,
   * and a confirmed order for `ordered` at 50.00 each, made by `maker`. */
  async function setup(o: { stock: string; rate: string; ordered: string; serials?: string[]; maker?: Principal }) {
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      await setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: moneyString().parse('10000000'), reason: 'Test' });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      // An HSN of its own, rated from the test's day, so no other file's rate is the one in force for it (RC-115).
      const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `D-${tag()}`, name: 'Battery pack', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: o.serials !== undefined, hasChassis: false, purchasePrice: unitPriceString().parse('30') });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: placeId,
        qty: q(o.stock), rate: unitPriceString().parse(o.rate), batches: [{ batchNo: 'B1', qty: q(o.stock) }],
        ...(o.serials === undefined ? {} : { units: o.serials.map((serialNo) => ({ serialNo })) }) }] });
      return { partyId, itemId, placeId };
    }, o.maker);
    // The party's list prices the item at the orders' 50.00: a priced line with no list rate needs approval (#256).
    await priceListFrom(su, DATE, { [made.itemId]: '50' }, { partyId: made.partyId });
    const at = await run(async (ctx) => {
      const { partyId, itemId, placeId } = made;
      const { id: orderId } = await addOrder(ctx, { partyId, businessDate: DATE, notes: null, lines: [{ itemId, qty: q(o.ordered),
        rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') }] });
      await confirmOrderNow(ctx, { id: orderId });
      const order = await getOrderById(ctx, { id: orderId });
      return { partyId, itemId, placeId, orderId, orderLineId: order.lines[0]?.id ?? '' };
    }, o.maker);
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [at.itemId]);
    return { ...at, batchId: batch?.id ?? '' };
  }
  type At = Awaited<ReturnType<typeof setup>>;
  /** Another confirmed order for the same party and item, for `ordered`, made by `maker`. */
  const another = (at: At, ordered: string, maker: Principal = staff): Promise<At> => run(async (ctx) => {
    const { id: orderId } = await addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ itemId: at.itemId,
      qty: q(ordered), rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') }] });
    await confirmOrderNow(ctx, { id: orderId });
    return { ...at, orderId, orderLineId: (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '' };
  }, maker);
  const draft = (at: At, qty: string, serials: string[] = [], as: Principal = staff) => run((ctx) => addDelivery(ctx, { orderId: at.orderId,
    locationId: at.placeId, businessDate: DATE, notes: null,
    lines: [{ orderLineId: at.orderLineId, qty: q(qty), batches: [{ batchId: at.batchId, qty: q(qty) }], serials }] }), as);
  const deliver = async (at: At, qty: string, serials: string[] = []) => {
    const { id } = await draft(at, qty, serials);
    return { id, ...(await run((ctx) => postDeliveryNow(ctx, { id }))) };
  };
  const takeBack = async (at: At, deliveryId: string, qty: string, serials: string[] = [], on = DATE) => {
    const d = await run((ctx) => getDeliveryById(ctx, { id: deliveryId }));
    // A serialised unit comes back only into a rejects place (D-036).
    const locationId = serials.length === 0 ? at.placeId
      : (await run((ctx) => addPlace(ctx, { code: `L${tag()}`, name: `Rejects ${tag()}`, kind: 'rejected' }))).id;
    const { id } = await run((ctx) => addDeliveryReturn(ctx, { deliveryId, locationId, businessDate: on, reason: 'Came back', notes: null,
      lines: [{ deliveryLineId: d.lines[0]?.id ?? '', qty: q(qty), batches: [{ batchId: at.batchId, qty: q(qty) }], serials,
        conditions: serials.map((serialNo) => ({ serialNo, condition: 'used' as const })) }] }));
    return { id, locationId, ...(await run((ctx) => postDeliveryReturnNow(ctx, { id }))) };
  };
  // A document's entry, as lines "account debit credit", read as the superuser from the books themselves.
  const entryOf = async (table: string, id: string) => (await su.query<{ line: string }>(`select a.system_key || ' ' || l.debit || ' ' || l.credit
    as line from radcore.journal_lines l join radcore.journal_entries e on e.id = l.entry_id join radcore.accounts a on a.id = l.account_id
    where e.source_table = $1 and e.source_id = $2 order by l.line_no`, [table, id])).rows.map((r) => r.line);
  const onHand = async (itemId: string, locationId: string) => (await su.query<{ qty: string; value: string }>(`select
    coalesce(sum(case direction when 'in' then qty when 'out' then -qty else 0 end), 0)::numeric(18, 0)::text as qty,
    coalesce(sum(case direction when 'out' then -value else value end), 0)::numeric(18, 2)::text as value
    from radcore.stock_movements where item_id = $1 and location_id = $2`, [itemId, locationId])).rows[0];

  // F5, RC-125: part of the order goes, at the place's average, through GDNI; the rest goes and the order closes.
  it('delivers part of an order at the average through GDNI, then the rest, which closes the order', async () => {
    const at = await setup({ stock: '4', rate: '30', ordered: '3' });
    const first = await deliver(at, '1');
    expect(first.number).toMatch(/^DC\/\d{2}-\d{2}\/\d{5}$/);
    expect(await entryOf('deliveries', first.id)).toEqual(['gdni 30.00 0.00', 'stock 0.00 30.00']);
    const d = await run((ctx) => getDeliveryById(ctx, { id: first.id }));
    expect([d.status, d.lines.map((l) => [l.qty, l.value, l.taxable, l.gst, l.batches])]).toEqual(['posted',
      [['1.000', '30.00', '50.00', '2.50', [{ batchId: at.batchId, batchNo: 'B1', qty: '1' }]]]]);
    expect((await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status).toBe('confirmed');
    // Only what's left of the order goes: 2 of 3.
    expect(await failure(draft(at, '3'))).toBe('over_quantity');
    await deliver(at, '2');
    expect([(await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status, await onHand(at.itemId, at.placeId)])
      .toEqual(['closed', { qty: '1', value: '30.00' }]);
    expect(await failure(draft(at, '1'))).toBe('wrong_status');
  });

  // ADR-006 §4, RC-207: a return takes round(V × q / Q, 2); the last of the line clears it exactly, back into its batch.
  it('takes goods back at their share of what they went out at, the last return clearing the line exactly', async () => {
    const at = await setup({ stock: '3', rate: '33.333334', ordered: '3' });
    const sent = await deliver(at, '3');
    expect(await entryOf('deliveries', sent.id)).toEqual(['gdni 100.00 0.00', 'stock 0.00 100.00']);
    const one = await takeBack(at, sent.id, '1');
    expect(one.number).toMatch(/^DR\/\d{2}-\d{2}\/\d{5}$/);
    expect(await entryOf('delivery_returns', one.id)).toEqual(['stock 33.33 0.00', 'gdni 0.00 33.33']);
    const ofParty = async (partyId: string) => (await run((ctx) => listDeliveryReturnsPage(ctx, { limit: 10, filter: { partyId } }))).items.map((r) => r.id);
    expect([await ofParty(at.partyId), await ofParty(randomUUID())]).toEqual([[one.id], []]);
    // More than is still out, or from a batch it didn't leave in, is refused.
    const d = await run((ctx) => getDeliveryById(ctx, { id: sent.id }));
    const line = (qty: string, batchId = at.batchId) => [{ deliveryLineId: d.lines[0]?.id ?? '', qty: q(qty), batches: [{ batchId, qty: q(qty) }], serials: [] }];
    const retry = (lines: ReturnType<typeof line>) => failure(run((ctx) => addDeliveryReturn(ctx, { deliveryId: sent.id, locationId: at.placeId,
      businessDate: DATE, reason: 'Came back', notes: null, lines })));
    expect([await retry(line('3')), await retry(line('1', randomUUID()))]).toEqual(['over_quantity', 'over_quantity']);
    const rest = await takeBack(at, sent.id, '2');
    expect(await entryOf('delivery_returns', rest.id)).toEqual(['stock 66.67 0.00', 'gdni 0.00 66.67']);
    expect(await onHand(at.itemId, at.placeId)).toEqual({ qty: '3', value: '100.00' });
    // Taken back whole, it has nothing left to invoice.
    const waiting = await run((ctx) => listToInvoicePage(ctx, { limit: 50, filter: { partyId: at.partyId } }));
    expect(waiting.items).toEqual([]);
  });

  // RAD-178: page 2 of the to-invoice list takes page 1's cursor, with no delivery twice and none missed.
  it('pages the deliveries left to invoice with no overlap or gap', async () => {
    const at = await setup({ stock: '3', rate: '30', ordered: '3' });
    const ids = [(await deliver(at, '1')).id, (await deliver(at, '1')).id, (await deliver(at, '1')).id];
    const one = await run((ctx) => listToInvoicePage(ctx, { limit: 2, filter: { partyId: at.partyId } }));
    const two = await run((ctx) => listToInvoicePage(ctx, { limit: 2, after: one.next ?? '', filter: { partyId: at.partyId } }));
    expect([one.items.length, two.items.length, two.next]).toEqual([2, 1, null]);
    expect([...one.items, ...two.items].map((d) => d.id).sort()).toEqual(ids.sort());
  });

  // The count stands beside the list (D-089): one taken back whole leaves both, and takes no place on a page.
  it('counts what the to-invoice list holds, and fills a page past one with nothing left', async () => {
    const mine = person(['sales:read']);
    const at = await setup({ stock: '2', rate: '30', ordered: '2', maker: mine });
    const first = await deliver(at, '1');
    const second = await deliver(at, '1');
    const counted = async () => (await run((ctx) => salesDraftCounts(ctx), mine)).toInvoice;
    expect(await counted()).toBe(2);
    await takeBack(at, first.id, '1');
    const page = await run((ctx) => listToInvoicePage(ctx, { limit: 1, filter: {} }), mine);
    expect([await counted(), page.items.map((d) => d.id), page.next]).toEqual([1, [second.id], null]);
  });

  it('keeps a part-invoiced delivery to invoice, and brings it back when its invoice is cancelled', async () => {
    const mine = person(['sales:read']);
    const at = await setup({ stock: '2', rate: '30', ordered: '2', maker: mine });
    const sent = await deliver(at, '2');
    const lineId = (await run((ctx) => getDeliveryById(ctx, { id: sent.id }))).lines[0]?.id ?? '';
    const bill = async () => {
      const { id } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: lineId, qty: q('1') }] }));
      await run((ctx) => postInvoiceNow(ctx, { id }), SYSTEM);
      return id;
    };
    const waits = async () => [(await run((ctx) => salesDraftCounts(ctx), mine)).toInvoice,
      (await run((ctx) => listToInvoicePage(ctx, { limit: 5, filter: {} }), mine)).items.map((d) => d.id)];
    const first = await bill();
    expect(await waits()).toEqual([1, [sent.id]]);
    const last = await bill();
    // Billed on two, the line's bill is the first by date then id, whichever row the database reads first.
    expect(await run((ctx) => billOf(ctx, lineId))).toBe([first, last].sort()[0]);
    expect(await waits()).toEqual([0, []]);
    await run((ctx) => cancelInvoiceNow(ctx, { id: last, businessDate: DATE, reason: 'Billed in error' }), SYSTEM);
    expect(await waits()).toEqual([1, [sent.id]]);
  });

  it('says what state each returned unit is in, and cancelling the return gives it back the one it had (D-059)', async () => {
    const [a, b] = [`SN-${tag()}`, `SN-${tag()}`];
    const at = await setup({ stock: '2', rate: '30', ordered: '2', serials: [a, b] });
    const sent = await deliver(at, '2', [a, b]);
    const lineId = (await run((ctx) => getDeliveryById(ctx, { id: sent.id }))).lines[0]?.id ?? '';
    const rejects = (await run((ctx) => addPlace(ctx, { code: `L${tag()}`, name: `Rejects ${tag()}`, kind: 'rejected' }))).id;
    const draftBack = (conditions: { serialNo: string; condition: 'used' | 'damaged' }[]) => run((ctx) => addDeliveryReturn(ctx, { deliveryId: sent.id,
      locationId: rejects, businessDate: DATE, reason: 'Came back', notes: null,
      lines: [{ deliveryLineId: lineId, qty: q('2'), batches: [{ batchId: at.batchId, qty: q('2') }], serials: [a, b], conditions }] }));
    const states = async () => (await su.query<{ condition: string }>('select condition from radcore.units where item_id = $1 order by serial_no = $2 desc',
      [at.itemId, a])).rows.map((r) => r.condition);
    expect(await failure(draftBack([{ serialNo: a, condition: 'used' }]))).toBe('condition_required');
    const { id } = await draftBack([{ serialNo: a, condition: 'used' }, { serialNo: b, condition: 'damaged' }]);
    // A draft from before a reason was asked for says so at posting.
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.delivery_returns set reason = null from p where id = $1`, [id]);
    expect(await failure(run((ctx) => postDeliveryReturnNow(ctx, { id })))).toBe('reason_required');
    // Declared on the route, or production answers 500 for it.
    expect(postDeliveryReturn.errors).toEqual(expect.arrayContaining(['reason_required', 'condition_required']));
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.delivery_returns set reason = 'Came back' from p where id = $1`, [id]);
    await run((ctx) => postDeliveryReturnNow(ctx, { id }));
    expect(await states()).toEqual(['used', 'damaged']);
    await run((ctx) => cancelDeliveryReturnNow(ctx, { id, businessDate: today(), reason: 'Entered by mistake' }));
    expect(await states()).toEqual(['new', 'new']);
  });

  // RAD-278: until its cancellation the invoice still bills the goods, so a return dated earlier would take them off twice.
  it('dates a return, and the delivery\'s cancellation, no earlier than the cancellation that freed the goods', async () => {
    const at = await setup({ stock: '1', rate: '30', ordered: '1' });
    const sent = await deliver(at, '1');
    // Drafted while nothing is billed, so only its posting can refuse it.
    const early = await run(async (ctx) => addDeliveryReturn(ctx, { deliveryId: sent.id, locationId: at.placeId, businessDate: DATE, reason: 'Came back', notes: null,
      lines: [{ deliveryLineId: (await getDeliveryById(ctx, { id: sent.id })).lines[0]?.id ?? '', qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }] }));
    const lineId = (await run((ctx) => getDeliveryById(ctx, { id: sent.id }))).lines[0]?.id ?? '';
    const { id } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: lineId, qty: q('1') }] }));
    await run((ctx) => postInvoiceNow(ctx, { id }), SYSTEM);
    await run((ctx) => cancelInvoiceNow(ctx, { id, businessDate: today(), reason: 'Billed in error' }), SYSTEM);
    const cancel = () => failure(run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: DATE, reason: 'Wrong customer' })));
    expect([await failure(takeBack(at, sent.id, '1')), await failure(run((ctx) => postDeliveryReturnNow(ctx, { id: early.id }))), await cancel()])
      .toEqual(['date_before_source', 'date_before_source', 'date_before_source']);
    const back = await takeBack(at, sent.id, '1', [], today());
    // A cancelled return frees its goods on its cancellation's day too.
    await run((ctx) => cancelDeliveryReturnNow(ctx, { id: back.id, businessDate: today(), reason: 'Entered by mistake' }));
    expect([await failure(takeBack(at, sent.id, '1')), await cancel()]).toEqual(['date_before_source', 'date_before_source']);
    expect((await takeBack(at, sent.id, '1', [], today())).number).toMatch(/^DR\//);
  });

  // RC-111 (ADR-007 §4): a delivery is dated neither after today nor before its order.
  it('dates a delivery no earlier than its order and no later than today', async () => {
    const at = await setup({ stock: '1', rate: '30', ordered: '1' });
    const dated = (businessDate: string) => failure(run((ctx) => addDelivery(ctx, { orderId: at.orderId, locationId: at.placeId, businessDate,
      notes: null, lines: [{ orderLineId: at.orderLineId, qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }] })));
    expect([await dated('2026-11-14'), await dated('2999-01-01'), await dated(DATE)]).toEqual(['date_before_source', 'date_in_future', 'ok']);
  });

  // ADR-007 §1: once a delivery names an order's lines they're fixed, and an order with goods gone isn't cancelled.
  it('fixes an order’s lines once it has a delivery, and refuses to cancel one with goods gone', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '2' });
    await deliver(at, '1');
    const lines = [{ itemId: at.itemId, qty: q('3'), rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') }];
    const order = await run((ctx) => getOrderById(ctx, { id: at.orderId }));
    expect(await failure(run((ctx) => changeOrder(ctx, { id: at.orderId, partyId: at.partyId, businessDate: order.businessDate, notes: null, lines }))))
      .toBe('order_delivered');
    expect(await failure(run((ctx) => cancelOrderNow(ctx, { id: at.orderId, reason: 'Changed mind' })))).toBe('order_delivered');
  });

  it('lets an order’s lines change once its only delivery is cancelled, keeping the line’s id (RAD-278, D-103)', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '2' });
    const sent = await deliver(at, '1');
    await run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: DATE, reason: 'Wrong customer' }));
    const order = await run((ctx) => getOrderById(ctx, { id: at.orderId }));
    const change = (lines: { itemId: string; qty: string }[]) => run((ctx) => changeOrder(ctx, { id: at.orderId, partyId: at.partyId,
      businessDate: order.businessDate, notes: null, lines: lines.map((l) => ({ itemId: l.itemId, qty: q(l.qty),
        rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') })) }));
    await change([{ itemId: at.itemId, qty: '3' }]);
    const after = await run((ctx) => getOrderById(ctx, { id: at.orderId }));
    expect(after.lines.map((l) => [l.id, Number(l.qty)])).toEqual([[at.orderLineId, 3]]);
  });

  // A person, made now in a transaction of its own, as the approval engine reads their account's age (RAD-38).
  const newUser = async (permissions: string[], role = 'stores'): Promise<Principal> => {
    const { rows } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Test person', $2 from p returning id`,
    [`deliveries-${randomUUID()}@example.test`, role]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions, role };
  };

  // M3-07 at 'deliver' (RC-061, ADR-007 §9): credit is checked again as the goods go, counting what was delivered and
  // not invoiced; over it, posting waits for someone else's override.
  it('stops a delivery over the party’s credit until someone else approves an override', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '2' });
    await deliver(at, '1');
    // 52.50 is delivered and not invoiced; the next 52.50 takes the party past a limit of 100.00.
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: 30, creditLimit: moneyString().parse('100'), reason: 'Lower' }));
    const maker = await newUser(KEYS);
    const approver = await newUser(['sales:override']);
    const { id } = await draft(at, '1', [], maker);
    const refused = await run((ctx) => postDeliveryNow(ctx, { id }), maker).then(() => null, (e: unknown) => e as AppError);
    expect([refused?.code, refused?.issues.map((i) => i.code)]).toEqual(['needs_override', ['over_limit']]);
    const request = await run((ctx) => askDeliveryOverride(ctx, { id }), maker);
    // The page then offers no second request.
    expect((await run((ctx) => getDeliveryById(ctx, { id }), maker)).waitingApproval).toBe(true);
    expect(await failure(run((ctx) => decideApproval(ctx, deliveryOverride, request.id, { decision: 'approve', versionHash: request.versionHash }),
      maker))).toBe('own_request');
    await run((ctx) => decideApproval(ctx, deliveryOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), approver);
    expect((await run((ctx) => postDeliveryNow(ctx, { id }), maker)).number).toMatch(/^DC\//);
  });

  // ADR-007 §9: a draft edited while its request waits can't be approved as asked, so its maker asks again.
  it('offers the override again once the waiting delivery is edited', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '2' });
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: 30, creditLimit: moneyString().parse('0'), reason: 'No credit' }));
    const maker = await newUser(KEYS);
    const { id } = await draft(at, '2', [], maker);
    const waiting = async () => (await run((ctx) => getDeliveryById(ctx, { id }), maker)).waitingApproval;
    await run((ctx) => askDeliveryOverride(ctx, { id }), maker);
    await run((ctx) => changeDelivery(ctx, { id, orderId: at.orderId, locationId: at.placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: at.orderLineId, qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }] }), maker);
    expect(await waiting()).toBe(false);
    await run((ctx) => askDeliveryOverride(ctx, { id }), maker);
    expect(await waiting()).toBe(true);
  });

  // A draft whose item has lost its rate says why, as a draft order does.
  it('says why a draft delivery’s GST can’t be worked out', async () => {
    const at = await setup({ stock: '1', rate: '30', ordered: '1' });
    const { id } = await draft(at, '1');
    const note = async () => (await run((ctx) => getDeliveryById(ctx, { id }))).gstNote;
    expect(await note()).toBeNull();
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.items set hsn = $2 from p where id = $1`, [at.itemId, `9998${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`]);
    expect(await note()).toContain('No GST rate covers');
  });

  // The architect on RAD-114: a draft delivery thrown away closes its pending override request, superseded.
  it('closes a draft delivery’s pending override as superseded when the draft is thrown away', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '2' });
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: 30, creditLimit: moneyString().parse('0'), reason: 'No credit' }));
    const maker = await newUser(KEYS);
    const approver = await newUser(['sales:override']);
    const { id } = await draft(at, '1', [], maker);
    const request = await run((ctx) => askDeliveryOverride(ctx, { id }), maker);
    await run((ctx) => dropDelivery(ctx, { id }), maker);
    expect(await failure(run((ctx) => decideApproval(ctx, deliveryOverride, request.id, { decision: 'approve', versionHash: request.versionHash }),
      approver))).toBe('not_pending');
    expect((await su.query<{ status: string }>('select status from radcore.approvals where id = $1', [request.id])).rows[0]?.status).toBe('superseded');
  });

  // ADR-006 §5: a serialised unit leaves on its delivery line with `delivered`, and comes back with `delivery_returned`.
  it('sends a serialised unit out on its delivery line and takes it back', async () => {
    const serial = `SN-${tag()}`;
    const at = await setup({ stock: '1', rate: '30', ordered: '1', serials: [serial] });
    expect(await failure(draft(at, '1', []).then(({ id }) => run((ctx) => postDeliveryNow(ctx, { id }))))).toBe('units_mismatch');
    const sent = await deliver(at, '1', [serial]);
    const unit = async () => (await su.query<{ ownership: string; sale: string | null }>(`select ownership, sale_line_id as sale
      from radcore.units where item_id = $1`, [at.itemId])).rows[0];
    const d = await run((ctx) => getDeliveryById(ctx, { id: sent.id }));
    expect(await unit()).toEqual({ ownership: 'customer', sale: d.lines[0]?.id });
    // Not straight back into the store it is sold from.
    expect(await failure(run((ctx) => addDeliveryReturn(ctx, { deliveryId: sent.id, locationId: at.placeId, businessDate: DATE, reason: 'Came back', notes: null,
      lines: [{ deliveryLineId: d.lines[0]?.id ?? '', qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [serial], conditions: [{ serialNo: serial, condition: 'used' }] }] }))))
      .toBe('not_a_rejects_place');
    await takeBack(at, sent.id, '1', [serial]);
    expect((await unit())?.ownership).toBe('ours');
  });

  // D-068: the customer has unit B, the sale says A. The swap brings A back and sends B out on the same line, the costs
  // changing places; however the sale is then undone, Cost of Goods Sold and GDNI end at nothing.
  it('puts a sold serial right once invoiced and approved, and the sale still unwinds to nothing', async () => {
    const approver = await newUser(['stock:approve', 'credit_notes:approve']);
    for (const undo of ['credit note', 'cancel and return'] as const) {
      const [a, b] = [`SN-${tag()}`, `SN-${tag()}`];
      const at = await setup({ stock: '1', rate: '30', ordered: '1', serials: [a] });
      await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: at.itemId,
        locationId: at.placeId, qty: q('1'), rate: unitPriceString().parse('32'), batches: [{ batchNo: 'B1', qty: q('1') }], units: [{ serialNo: b }] }] }));
      const sent = await deliver(at, '1', [a]);
      const lineId = (await run((ctx) => getDeliveryById(ctx, { id: sent.id }))).lines[0]?.id ?? '';
      const ask = (serialOut: string, serialIn: string) => run((ctx) => askUnitSwap(ctx, { id: sent.id, deliveryLineId: lineId,
        serialOut, serialIn, reason: 'Wrong one typed' }));
      expect(await failure(ask(a, b))).toBe('swap_not_invoiced');
      const { id: invoiceId } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: lineId, qty: q('1') }] }));
      await run((ctx) => postInvoiceNow(ctx, { id: invoiceId }), SYSTEM);
      const swap = async (serialOut: string, serialIn: string, waiting?: Awaited<ReturnType<typeof ask>>) => {
        const asked = waiting ?? await ask(serialOut, serialIn);
        await run((ctx) => decideApproval(ctx, unitSwapSpec, asked.id, { decision: 'approve', versionHash: asked.versionHash }), approver);
        return (await su.query<{ id: string }>('select record_id as id from radcore.approvals where id = $1', [asked.id])).rows[0]?.id ?? '';
      };
      // Held for someone else's order: not free to take.
      const other = await another(at, '1');
      const hold = (kind: 'reserved' | 'released') => run((ctx) => postUnitEvents(ctx, { sourceTable: 'bookings', sourceId: randomUUID(),
        businessDate: today(), changes: [{ itemId: at.itemId, serialNo: b, kind, ...(kind === 'reserved' ? { promisedTo: other.orderLineId } : {}) }] }));
      await hold('reserved');
      expect(await failure(ask(a, b))).toBe('swap_unit_unavailable');
      await hold('released');
      const chassis = (on: boolean) => su.query(`with p as (select set_config('app.principal', 'system:test', true))
        update radcore.items set has_chassis = $2 from p where id = $1`, [at.itemId, on]);
      await chassis(true);
      expect(await failure(ask(a, b))).toBe('chassis_required');
      await chassis(false);
      const waiting = await ask(a, b);
      // Approves own documents only, though they may write any delivery: this one is someone else's.
      const narrow: Principal = { kind: 'user', userId: randomUUID(), permissions: [...KEYS, 'stock:approve'], ownScope: ['stock:approve'] };
      expect(await failure(run((ctx) => decideApproval(ctx, unitSwapSpec, waiting.id, { decision: 'reject', reason: 'No' }), narrow))).toBe('not_found');
      expect((await run((ctx) => listPendingApprovals(ctx, unitSwapSpec, { limit: 100 }), narrow)).items).toEqual([]);
      expect(await failure(ask(a, b))).toBe('swap_pending');
      // The delivery's page says what waits, and after approval that it was approved (D-068).
      const shown = async () => (await run((ctx) => getDeliveryById(ctx, { id: sent.id }))).swaps.map((s) => [s.serialOut, s.serialIn, s.askedBy !== '', s.waiting]);
      expect(await shown()).toEqual([[a, b, true, true]]);
      const first = await swap(a, b, waiting);
      expect(await shown()).toEqual([[a, b, true, false]]);
      expect(await entryOf('unit_swaps', first)).toEqual(['stock 30.00 0.00', 'stock 0.00 32.00', 'cogs 2.00 0.00']);
      // The sales report counts the correction's cost as profit by bill does (D-094, D-105).
      const [reported, billed] = await run(async (ctx) => {
        const dates = { from: DATE, to: today() };
        const rows = await Promise.all((['product', 'store'] as const).map(async (by) =>
          (await salesBy(ctx, { by, ...dates })).rows.find((r) => r.key === (by === 'product' ? at.itemId : at.placeId))));
        let profit = dec('0');
        let after: string | null = null;
        do {
          const page: Awaited<ReturnType<typeof profitByBill>> = await profitByBill(ctx, { filter: dates, limit: 200, ...(after === null ? {} : { after }) });
          for (const b of page.items) if (b.partyId === at.partyId) profit = profit.plus(dec(b.profit as string));
          after = page.next;
        } while (after !== null);
        return [rows.map((r) => [r?.cost, r?.profit]), profit.toFixed(2)];
      }, SYSTEM);
      expect([reported, billed]).toEqual([[['32.00', '18.00'], ['32.00', '18.00']], '18.00']);
      expect((await run((ctx) => getDeliveryById(ctx, { id: sent.id }))).lines[0]?.serials).toEqual([b]);
      expect(await failure(ask(a, b))).toBe('not_on_source');
      // A second swap on the same line, and back again.
      const second = await swap(b, a);
      expect(await entryOf('unit_swaps', second)).toEqual(['stock 32.00 0.00', 'stock 0.00 30.00', 'cogs 0.00 2.00']);
      const third = await swap(a, b);
      const documents: [string, string][] = [['invoices', invoiceId], ['unit_swaps', first], ['unit_swaps', second], ['unit_swaps', third],
        ['deliveries', sent.id]];
      let refused: string | undefined;
      if (undo === 'credit note') {
        const rejects = (await run((ctx) => addPlace(ctx, { code: `L${tag()}`, name: `Rejects ${tag()}`, kind: 'rejected' }))).id;
        const inv = await run((ctx) => getInvoiceById(ctx, { id: invoiceId }));
        const { id } = await run((ctx) => addCreditNote(ctx, { invoiceId, kind: 'goods', businessDate: today(), locationId: rejects,
          reason: 'Came back', refund: null, lines: [{ invoiceLineId: inv.lines[0]?.id ?? '', qty: q('1'),
            batches: [{ batchId: at.batchId, qty: q('1') }], serials: [b], conditions: [{ serialNo: b, condition: 'used' }] }] }));
        const asked = await run((ctx) => askCreditNoteApproval(ctx, { id }));
        await run((ctx) => decideApproval(ctx, creditNoteApprovalSpec, asked.id, { decision: 'approve', versionHash: asked.versionHash }), approver);
        documents.push(['credit_notes', id]);
      } else {
        await run((ctx) => cancelInvoiceNow(ctx, { id: invoiceId, businessDate: today(), reason: 'Sale undone' }));
        refused = await failure(run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: today(), reason: 'Sale undone' })));
        // Dated as the invoice's cancel, so the goods are never both billed and returned on an earlier day.
        documents.push(['delivery_returns', (await takeBack(at, sent.id, '1', [b], today())).id]);
      }
      // A swapped delivery is not cancelled: it is taken back.
      expect(refused).toBe(undo === 'credit note' ? undefined : 'serial_swapped');
      const lines = (await Promise.all(documents.map(([table, id]) => entryOf(table, id)))).flat();
      for (const account of ['cogs ', 'gdni ']) {
        expect([account, lines.filter((l) => l.startsWith(account))
          .reduce((t, l) => t.plus(dec(l.split(' ')[1] ?? '0')).minus(dec(l.split(' ')[2] ?? '0')), dec('0')).toFixed(2)]).toEqual([account, '0.00']);
      }
      expect((await su.query('select 1 from radcore.units where item_id = $1 and ownership <> $2', [at.itemId, 'ours'])).rowCount).toBe(0);
    }
  });

  // D-105: GDNI gives back the line's share, whatever the returned unit itself cost, so it ends at 0 once the rest is billed.
  it('clears GDNI when units of two costs go out on one line and the cheaper comes back, before or after billing', async () => {
    for (const billedFirst of [false, true]) {
      const [dear, cheap] = [`SN-${tag()}`, `SN-${tag()}`];
      const at = await setup({ stock: '1', rate: '40', ordered: '2', serials: [dear] });
      await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: at.itemId,
        locationId: at.placeId, qty: q('1'), rate: unitPriceString().parse('20'), batches: [{ batchNo: 'B1', qty: q('1') }], units: [{ serialNo: cheap }] }] }));
      const sent = await deliver(at, '2', [dear, cheap]);
      const lineId = (await run((ctx) => getDeliveryById(ctx, { id: sent.id }))).lines[0]?.id ?? '';
      const bill = async () => {
        const { id } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: lineId, qty: q('1') }] }));
        await run((ctx) => postInvoiceNow(ctx, { id }), SYSTEM);
        return ['invoices', id] as const;
      };
      const back = async () => ['delivery_returns', (await takeBack(at, sent.id, '1', [cheap])).id] as const;
      const steps = billedFirst ? [await bill(), await back()] : [await back(), await bill()];
      const gdni = [];
      for (const [table, id] of [['deliveries', sent.id] as const, ...steps]) {
        gdni.push(...(await entryOf(table, id)).filter((l) => l.startsWith('gdni ')));
      }
      expect(gdni.reduce((t, l) => t.plus(dec(l.split(' ')[1] ?? '0')).minus(dec(l.split(' ')[2] ?? '0')), dec('0')).toFixed(2)).toBe('0.00');
    }
  });

  // auditor-2 on #365: a return's unit that has moved on since (here to a demo place) can't be sent out again by
  // cancelling the return: units_mismatch, declared on the route, never a 500.
  it('refuses to cancel a return whose unit has moved on since (units_mismatch)', async () => {
    const serial = `SN-${tag()}`;
    const at = await setup({ stock: '1', rate: '30', ordered: '1', serials: [serial] });
    const sent = await deliver(at, '1', [serial]);
    const back = await takeBack(at, sent.id, '1', [serial]);
    const demo = await run(async (ctx) => (await addPlace(ctx, { code: `L${tag()}`, name: `Demo ${tag()}`, kind: 'demo' })).id);
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, transfers: [{ itemId: at.itemId,
      from: back.locationId, to: demo, qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], units: [{ serialNo: serial }] }] }));
    expect(await failure(run((ctx) => cancelDeliveryReturnNow(ctx, { id: back.id, businessDate: DATE, reason: 'Entered by mistake' }))))
      .toBe('units_mismatch');
  });

  // ADR-007 §1, ADR-001 §6a: a delivery is its order's owner's, whoever made it. A salesperson holding sales:read over
  // their own sees the delivery stores made of their order, and not one of a colleague's order.
  it('shows a salesperson at own scope the deliveries of their own orders, whoever made them, and no others', async () => {
    const mine = person(['sales:read']);
    const at = await setup({ stock: '2', rate: '30', ordered: '1', maker: mine });
    const theirs = await another(at, '1');
    const { id } = await draft(at, '1');
    await draft(theirs, '1');
    const listed = await run((ctx) => listDeliveriesPage(ctx, { limit: 50, filter: { partyId: at.partyId } }), mine);
    expect(listed.items.map((d) => d.id)).toEqual([id]);
    expect((await run((ctx) => getDeliveryById(ctx, { id }), mine)).id).toBe(id);
  });

  // E7's exemption (the architect on RAD-112): the party's credit at delivery counts a colleague's posted delivery to the
  // same party, yet nothing of that delivery reaches the person: not in the refusal, not in their list, not by its id.
  it('counts a colleague’s delivery in an own-scope person’s credit check, without showing it', async () => {
    const mine = person(['sales:read']);
    const at = await setup({ stock: '2', rate: '30', ordered: '1', maker: mine });
    const theirs = await deliver(await another(at, '1'), '1');
    // 52.50 is out on the colleague's delivery; this one's 52.50 takes the party past 100.00 only with it.
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: 30, creditLimit: moneyString().parse('100'), reason: 'Lower' }));
    const { id } = await draft(at, '1', [], mine);
    const refused = await run((ctx) => postDeliveryNow(ctx, { id }), mine).then(() => null, (e: unknown) => e as AppError);
    expect([refused?.code, refused?.issues.map((i) => i.code)]).toEqual(['needs_override', ['over_limit']]);
    expect(JSON.stringify([refused?.message, refused?.issues])).not.toContain(theirs.id);
    expect(JSON.stringify([refused?.message, refused?.issues])).not.toContain(theirs.number);
    const listed = await run((ctx) => listDeliveriesPage(ctx, { limit: 50, filter: { partyId: at.partyId } }), mine);
    expect(listed.items.map((d) => d.id)).toEqual([id]);
    expect(await failure(run((ctx) => getDeliveryById(ctx, { id: theirs.id }), mine))).toBe('not_found');
  });

  // ADR-006 §1's step 3 (auditor-2 on #247): two deliveries to one party, posted at once, take turns at its credit check,
  // so the second sees the first and two that pass alone can't together take the party past its limit.
  it('holds the party while a delivery checks its credit, so two at once can’t both pass on the same balance', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '1' });
    const other = await another(at, '1');
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: 30, creditLimit: moneyString().parse('100'), reason: 'Lower' }));
    const [a, b] = [await draft(at, '1'), await draft(other, '1')];
    const both = await Promise.all([a, b].map(({ id }) => failure(run((ctx) => postDeliveryNow(ctx, { id })))));
    expect(both.toSorted()).toEqual(['needs_override', 'ok']);
  });

  // ADR-007 §1: deliveries come from a sellable place only; a demo unit is moved to one first.
  it('refuses a delivery from a place that isn’t sellable', async () => {
    const at = await setup({ stock: '1', rate: '30', ordered: '1' });
    const demo = await run(async (ctx) => (await addPlace(ctx, { code: `L${tag()}`, name: `Demo ${tag()}`, kind: 'demo' })).id);
    expect(await failure(draft({ ...at, placeId: demo }, '1'))).toBe('place_not_sellable');
  });

  // ADR-007 §1 (the architect on RAD-112): a return reopens an order its deliveries closed, and not one closed short.
  it('reopens an order its deliveries closed when goods come back, but not one a person closed short', async () => {
    const at = await setup({ stock: '3', rate: '30', ordered: '1' });
    const sent = await deliver(at, '1');
    expect((await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status).toBe('closed');
    await takeBack(at, sent.id, '1');
    expect((await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status).toBe('confirmed');
    const short = await another(at, '2');
    const part = await deliver(short, '1');
    await run((ctx) => closeOrderNow(ctx, { id: short.orderId, reason: 'The customer took one' }));
    await takeBack(short, part.id, '1');
    expect((await run((ctx) => getOrderById(ctx, { id: short.orderId }))).status).toBe('closed');
  });

  // RAD-114 (ADR-007 §6, ADR-006 §4): a posted delivery's cancellation mirrors its stock at the value it went out at and
  // its entry on the cancellation's day, reopening an order its deliveries closed; refused once goods on it came back.
  const cancelled = (table: 'deliveries' | 'delivery_returns', id: string) => su.query<{ status: string; mirrors: string; entries: string }>(
    `select (select status from radcore.${table} where id = $1) as status,
      (select count(*) from radcore.stock_movements where source_id = $1 and reverses_movement_id is not null)::text as mirrors,
      (select count(*) from radcore.journal_entries where source_id = $1 and reverses_entry_id is not null)::text as entries`, [id])
    .then((r) => r.rows[0]);
  it('cancels a delivery, its goods back at the value they went out at, and opens the order it closed again', async () => {
    const at = await setup({ stock: '3', rate: '33.333334', ordered: '1' });
    const sent = await deliver(at, '1');
    expect((await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status).toBe('closed');
    expect(await failure(run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: '2026-11-14', reason: 'Wrong customer' }))))
      .toBe('date_before_source');
    await run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: DATE, reason: 'Wrong customer' }));
    expect([await cancelled('deliveries', sent.id), await onHand(at.itemId, at.placeId),
      (await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status])
      .toEqual([{ status: 'cancelled', mirrors: '1', entries: '1' }, { qty: '3', value: '100.00' }, 'confirmed']);
    expect(await failure(run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: DATE, reason: 'Twice' })))).toBe('wrong_status');
  });

  it('refuses to cancel a delivery once goods on it have come back', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '2' });
    const sent = await deliver(at, '2');
    await takeBack(at, sent.id, '1');
    expect(await failure(run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: DATE, reason: 'Wrong customer' }))))
      .toBe('delivery_in_use');
  });

  // RC-207: a cancelled return's goods go back out at the value they came back at, and the order closes again; not when
  // the order has been delivered again since, which would send more than was ordered.
  it('cancels a delivery return, its goods out again at the value they came back at', async () => {
    const at = await setup({ stock: '3', rate: '33.333334', ordered: '3' });
    const sent = await deliver(at, '3');
    const back = await takeBack(at, sent.id, '1');
    expect((await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status).toBe('confirmed');
    await run((ctx) => cancelDeliveryReturnNow(ctx, { id: back.id, businessDate: DATE, reason: 'Entered by mistake' }));
    expect([await cancelled('delivery_returns', back.id), await onHand(at.itemId, at.placeId),
      (await run((ctx) => getOrderById(ctx, { id: at.orderId }))).status])
      .toEqual([{ status: 'cancelled', mirrors: '1', entries: '1' }, { qty: '0', value: '0.00' }, 'closed']);
  });

  // RAD-250: the place still has enough, in another batch, but the one the return came back into has been taken from.
  it('refuses to cancel a return whose batch has been drawn on since, in the words of a cancellation', async () => {
    const at = await setup({ stock: '1', rate: '30', ordered: '1' });
    const sent = await deliver(at, '1');
    const back = await takeBack(at, sent.id, '1');
    const batchId = (await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [at.itemId])).rows[0]?.id ?? '';
    const move = { itemId: at.itemId, locationId: at.placeId, qty: q('1') };
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      outs: [{ ...move, batches: [{ batchId, qty: q('1') }] }] }));
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      ins: [{ ...move, rate: unitPriceString().parse('30'), batches: [{ batchNo: 'B2', qty: q('1') }] }] }));
    const said = await run((ctx) => cancelDeliveryReturnNow(ctx, { id: back.id, businessDate: DATE, reason: 'Entered by mistake' }))
      .then(() => 'ok', (e: unknown) => (e instanceof AppError ? [e.code, e.message, e.issues[0]?.message] : String(e)));
    expect(said).toEqual(['batch_short', 'The goods have gone since, so this can’t be cancelled', 'Batch B1 of Battery pack holds only 0 there']);
  });

  it('refuses to cancel a return once the order has been delivered again', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '1' });
    const sent = await deliver(at, '1');
    const back = await takeBack(at, sent.id, '1');
    await deliver(at, '1');
    expect(await failure(run((ctx) => cancelDeliveryReturnNow(ctx, { id: back.id, businessDate: DATE, reason: 'Entered by mistake' }))))
      .toBe('over_quantity');
  });

  // ADR-006 §5: a serialised unit delivered comes back with the cancellation, ours again, its sale cleared.
  it('brings a serialised unit back when its delivery is cancelled', async () => {
    const serial = `SN-${tag()}`;
    const at = await setup({ stock: '1', rate: '30', ordered: '1', serials: [serial] });
    const sent = await deliver(at, '1', [serial]);
    await run((ctx) => cancelDeliveryNow(ctx, { id: sent.id, businessDate: DATE, reason: 'Wrong customer' }));
    const { rows: [unit] } = await su.query<{ ownership: string; sale: string | null }>(`select ownership, sale_line_id as sale
      from radcore.units where item_id = $1`, [at.itemId]);
    expect(unit).toEqual({ ownership: 'ours', sale: null });
  });

  // The architect on RAD-114 (ADR-006 §4's accepted approximation, F15): a delivery that went below zero, its shortfall
  // revalued by a later receipt, is cancelled at the value it went out at; the revaluation stays, and the books still
  // agree with stock. Negative stock is the company's one setting, so it's on only for this delivery.
  it('cancels a delivery that went below zero and was revalued since, and the books check stays clean', async () => {
    const at = await setup({ stock: '1', rate: '30', ordered: '2' });
    const { id } = await run((ctx) => addDelivery(ctx, { orderId: at.orderId, locationId: at.placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: at.orderLineId, qty: q('2'), batches: [{ batchId: at.batchId, qty: q('1') }, { batchId: null, qty: q('1') }],
        serials: [] }] }));
    // Saved in the delivery's own transaction (the row lock holds other files' toggles off until it commits), then off again.
    try {
      await run(async (ctx) => {
        await saveSetting(ctx, NEGATIVE_STOCK, true);
        return postDeliveryNow({ ...ctx, settings: new Settings([{ key: 'stock.negative_stock', value: true }]) }, { id });
      });
    } finally {
      await run((ctx) => saveSetting(ctx, NEGATIVE_STOCK, null));
    }
    // One out at 30.00 and one at the estimate, 30.00; the receipt of one at 40.00 revalues the shortfall by -10.00 (F15).
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: at.itemId,
      locationId: at.placeId, qty: q('1'), rate: unitPriceString().parse('40'), batches: [{ batchNo: 'B2', qty: q('1') }] }] }));
    await run((ctx) => cancelDeliveryNow(ctx, { id, businessDate: DATE, reason: 'Wrong customer' }));
    expect(await onHand(at.itemId, at.placeId)).toEqual({ qty: '2', value: '60.00' });
    // As GET /books/check reads it, read-only at repeatable read, so the books and stock are one snapshot; and only this
    // item and place, since the check covers every item in the run, other files' included (auditor-2 on #289, RAD-76).
    const checked = await runInTransaction(db, { readOnly: true, isolation: 'repeatable read' }, staff, randomUUID(), (ctx) => checkBooks(ctx, {}));
    expect(checked.problems.filter((p) => p.itemId === at.itemId || p.locationId === at.placeId)).toEqual([]);
  });

  it('marks a couriered delivery delivered on a day from its own to today, and the order dispatched until then (D-058)', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '1' });
    const { id } = await draft(at, '1');
    await expect(run((ctx) => saveDeliveryCourier(ctx, { id, courier: { name: 'DTDC', trackingNumber: null, deliveredOn: dateString().parse(DATE) } })))
      .rejects.toMatchObject({ code: 'wrong_status' });
    await run((ctx) => postDeliveryNow(ctx, { id }));
    const { orderId } = await run((ctx) => getDeliveryById(ctx, { id }));
    const inTransit = async () => (await run((ctx) => getOrderById(ctx, { id: orderId }))).inTransit;
    const save = (deliveredOn?: string | null) => run((ctx) => saveDeliveryCourier(ctx, { id, courier: { name: 'DTDC', trackingNumber: null,
      ...(deliveredOn === undefined ? {} : { deliveredOn: deliveredOn === null ? null : dateString().parse(deliveredOn) }) } }));
    expect(await inTransit()).toBe(false);
    await save();
    expect(await inTransit()).toBe(true);
    await expect(save('2026-11-14')).rejects.toMatchObject({ code: 'date_before_source' });
    await expect(save('2099-01-01')).rejects.toMatchObject({ code: 'date_in_future' });
    await save(DATE);
    // A later save without the date keeps it.
    await save();
    expect([await inTransit(), (await run((ctx) => getDeliveryById(ctx, { id }))).courier?.deliveredOn]).toEqual([false, DATE]);
  });

  // RAD-244 (ADR-005 §7b): the courier sits beside the delivery, so a posted one takes it with its own row unchanged.
  it('adds, changes and removes courier details after posting, each in the audit, the challan as before', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '1' });
    const { id } = await deliver(at, '1');
    const row = async () => (await su.query('select * from radcore.deliveries where id = $1', [id])).rows;
    const challan = () => run(async (ctx) => challanPrint.layout(await challanPrint.read(ctx, id), 'a4'));
    const save = (courier: { name: string; trackingNumber: string | null } | null) => run((ctx) => saveDeliveryCourier(ctx, { id, courier }));
    const read = async () => [(await run((ctx) => getDeliveryById(ctx, { id }))).courier,
      (await run((ctx) => listDeliveriesPage(ctx, { limit: 50, filter: { partyId: at.partyId } }))).items[0]?.courier];
    const before = [await row(), await challan()];
    const first = { name: 'Blue Dart', trackingNumber: null, deliveredOn: null };
    const second = { name: 'DTDC', trackingNumber: 'X123', deliveredOn: null };
    await save(first);
    expect(await read()).toEqual([first, first]);
    await save(second);
    expect(await read()).toEqual([second, second]);
    expect([await row(), await challan()]).toEqual(before);
    await save(null);
    expect(await read()).toEqual([null, null]);
    expect((await su.query<{ op: string }>(`select op from radcore.audit_log where table_name = 'delivery_couriers' and owner_id = $1
      order by seq`, [id])).rows.map((r) => r.op)).toEqual(['insert', 'update', 'delete']);
  });

  it('refuses courier details on a cancelled delivery, someone else’s at own scope, and without the key', async () => {
    const at = await setup({ stock: '2', rate: '30', ordered: '1' });
    const { id } = await deliver(at, '1');
    const courier = { name: 'DTDC', trackingNumber: 'X123' };
    const save = (as: Principal = staff) => failure(run((ctx) => saveDeliveryCourier(ctx, { id, courier }), as));
    expect(await save(person(['deliveries:write']))).toBe('not_found');
    expect(await save({ ...person(), permissions: ['sales:read'] } as Principal)).toBe('not_found');
    await run((ctx) => cancelDeliveryNow(ctx, { id, businessDate: DATE, reason: 'Wrong customer' }));
    expect(await save()).toBe('wrong_status');
    // A draft takes them too, and they go with it when it's thrown away.
    const draftId = (await draft(at, '1')).id;
    await run((ctx) => saveDeliveryCourier(ctx, { id: draftId, courier }));
    await run((ctx) => dropDelivery(ctx, { id: draftId }));
    expect((await su.query('select 1 from radcore.delivery_couriers where delivery_id = $1', [draftId])).rowCount).toBe(0);
  });

  // D-105: a unit is chosen after its order is confirmed, so the delivery judges the chosen unit's own cost against the
  // order's price. The order passed at the average, 40 and then 48, under its 50.00.
  it('asks for an override when the delivered unit cost more than the order’s price, and again for a dearer one', async () => {
    const [cheap, dear, dearer] = [`C-${tag()}`, `D-${tag()}`, `E-${tag()}`];
    const at = await setup({ stock: '1', rate: '30', ordered: '1', serials: [cheap] });
    await run(async (ctx) => {
      for (const [serialNo, rate] of [[dear, '70'], [dearer, '80']] as const) {
        await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: at.itemId,
          locationId: at.placeId, qty: q('1'), rate: unitPriceString().parse(rate), batches: [{ batchNo: 'B1', qty: q('1') }], units: [{ serialNo }] }] });
      }
    });
    const approver = await newUser(['sales:override']);
    // The Owner, who alone posts an invoice dated in the past (D-089).
    const maker = await newUser(KEYS, 'owner');
    const approve = async (id: string) => {
      const request = await run((ctx) => askDeliveryOverride(ctx, { id }), maker);
      await run((ctx) => decideApproval(ctx, deliveryOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), approver);
    };
    const { id } = await draft(at, '1', [dear], maker);
    expect(await failure(run((ctx) => postDeliveryNow(ctx, { id }), maker))).toBe('needs_override');
    await approve(id);
    // Approved for that unit: the same draft with the dearer one asks again.
    await run((ctx) => changeDelivery(ctx, { id, orderId: at.orderId, locationId: at.placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: at.orderLineId, qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [dearer] }] }), maker);
    const swapped = { id };
    expect(await failure(run((ctx) => postDeliveryNow(ctx, { id }), maker))).toBe('needs_override');
    await approve(swapped.id);
    await run((ctx) => postDeliveryNow(ctx, { id: swapped.id }), maker);
    // On the invoice a changed price under the delivered unit's cost asks again; the unchanged one isn't judged again.
    const lineId = (await run((ctx) => getDeliveryById(ctx, { id: swapped.id }))).lines[0]?.id ?? '';
    const bill = async (rate?: string) => {
      const { id: invoiceId } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: lineId, qty: q('1'), ...(rate === undefined ? {} : { rate: unitPriceString().parse(rate) }) }] }), maker);
      return failure(run((ctx) => postInvoiceNow(ctx, { id: invoiceId }), maker));
    };
    expect([await bill('75'), await bill()]).toEqual(['needs_override', 'ok']);
  });

  // The average is 115, over the order's 50.00: the cheap unit raises nothing at its delivery, and an order the owner
  // approved as below cost carries the dear one through, asked once.
  it('asks nothing more for a unit under the price, or for one its order’s approval already covers', async () => {
    const [cheap, dear] = [`C-${tag()}`, `D-${tag()}`];
    const at = await setup({ stock: '1', rate: '30', ordered: '1', serials: [cheap] });
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: at.itemId,
      locationId: at.placeId, qty: q('1'), rate: unitPriceString().parse('200'), batches: [{ batchNo: 'B1', qty: q('1') }],
      units: [{ serialNo: dear }] }] }));
    expect((await deliver(at, '1', [cheap])).number).toMatch(/^DC\//);
    const approver = await newUser(['sales:override']);
    const maker = await newUser(KEYS);
    const { id: orderId } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ itemId: at.itemId,
      qty: q('1'), rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') }] }), maker);
    const request = await run((ctx) => askOrderOverride(ctx, { id: orderId }), maker);
    await run((ctx) => decideApproval(ctx, orderOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), approver);
    await run((ctx) => confirmOrderNow(ctx, { id: orderId }), maker);
    const orderLineId = (await run((ctx) => getOrderById(ctx, { id: orderId }))).lines[0]?.id ?? '';
    const { id } = await draft({ ...at, orderId, orderLineId }, '1', [dear], maker);
    expect((await run((ctx) => postDeliveryNow(ctx, { id }), maker)).number).toMatch(/^DC\//);
  });
});
