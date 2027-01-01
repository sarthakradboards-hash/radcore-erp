// RAD-137 (M4-02; ADR-008 §5, §6, §12, §15; ADR-006 §4a, §5, §6, F2, F21; RC-028, RC-205) on a real PostgreSQL, as the
// runtime login: goods receipts and QC. Each test makes its own supplier, item, places and placed purchase order, then
// its receipts, each in a committed transaction, as the routes run them.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, JOURNAL_SERIES, journalEntryById, journalPage, openFinancialYear } from '@radcore/lib-accounts';
import { percentString, quantityString, requestFor, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addOrder, addReceipt, changeReceipt, cancelOrder, cancelReceiptNow, changeOrder, closeOrder, getOrderById, getReceiptById, placeOrder, postReceipt,
  RECEIPT_SERIES,
} from '@radcore/lib-purchasing';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import { getGoodsReceipt, postGoodsReceipt } from '@radcore/lib-purchasing/contract';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import purchasingRoutes from '../apps/api/src/routes/purchasing.ts';
import { linesReceived, receivedOf } from '../packages/lib-purchasing/src/services/received.ts';
import { turnsHeldBy } from './books-turn.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { checker } from './second-person.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['purchasing:read', 'purchasing:write', 'inward:write', 'inward:qc', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'cost:read', 'gst:write', 'journal:read', 'stock:read'];
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the goods receipt tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('goods receipts and QC', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  // A role of the test's own with a PO limit high enough to place at once, so no built-in role another file reads changes.
  const staffWithLimit = async (): Promise<Principal> => {
    const key = `t_${[...randomBytes(10)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`;
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [key]);
      await c.query("insert into radcore.purchase_order_limits (role, max_total) values ($1, '100000000')", [key]);
      await c.query('commit');
    } finally {
      c.release();
    }
    return { kind: 'user', userId: randomUUID(), permissions: KEYS, role: key };
  };
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal) => runInTransaction(db, WRITE, as, randomUUID(), fn);

  type Setup = { serialised?: boolean; chassis?: boolean; rate: string; ordered: string; stock?: { qty: string; rate: string; serials?: string[] } };
  /** A supplier, an item at 5% GST, a Stores and a Rejected place, any opening stock at Stores, and a placed PO of
   * `ordered` at `rate`. */
  async function setup(o: Setup) {
    const staff = await staffWithLimit();
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const supplier = async () => (await addParty(ctx, { name: `Supplier ${tag()}`, kinds: ['supplier'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
      const supplierId = await supplier();
      const otherSupplierId = await supplier();
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `G-${tag()}`, name: 'Scooter', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: o.serialised === true, hasChassis: o.chassis === true, purchasePrice: unitPriceString().parse(o.rate) });
      const stores = (await addPlace(ctx, { code: `S${tag()}`, name: `Stores ${tag()}`, kind: 'stores' })).id;
      const rejects = (await addPlace(ctx, { code: `R${tag()}`, name: `Rejected ${tag()}`, kind: 'rejected' })).id;
      if (o.stock !== undefined) {
        await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: stores,
          qty: q(o.stock.qty), rate: unitPriceString().parse(o.stock.rate), batches: [{ batchNo: 'OPEN', qty: q(o.stock.qty) }],
          ...(o.stock.serials === undefined ? {} : { units: o.stock.serials.map((serialNo) => ({ serialNo })) }) }] });
      }
      return { supplierId, otherSupplierId, itemId, stores, rejects };
    }, staff);
    const order = (supplierId: string, qty: string) => run(async (ctx) => {
      const { id } = await addOrder(ctx, { supplierId, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId: made.itemId, qty: q(qty), rate: unitPriceString().parse(o.rate) }] });
      await placeOrder(ctx, { id });
      return { id, lineId: (await getOrderById(ctx, { id })).lines[0]?.id ?? '' };
    }, staff);
    return { ...made, staff, po: await order(made.supplierId, o.ordered), order };
  }
  type At = Awaited<ReturnType<typeof setup>>;
  const arrive = (at: At, received: string, po = at.po) => run((ctx) => addReceipt(ctx, { orderId: po.id, businessDate: DATE,
    locationId: at.stores, rejectsLocationId: at.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: po.lineId, received: q(received) }] }), at.staff);
  type QcIn = Parameters<typeof postReceipt>[1]['lines'][number];
  const inspect = async (at: At, id: string, qc: Omit<QcIn, 'lineId'>) => {
    const lineId = (await run((ctx) => getReceiptById(ctx, { id }), at.staff)).lines[0]?.id ?? '';
    return run((ctx) => postReceipt(checker(ctx), { id, lines: [{ lineId, ...qc }] }), at.staff);
  };
  const onHand = async (itemId: string, locationId: string) => (await pool.query<{ qty: string; value: string }>(`select
    coalesce(sum(case direction when 'in' then qty when 'out' then -qty else 0 end), 0)::numeric(18, 0)::text as qty,
    coalesce(sum(case direction when 'out' then -value else value end), 0)::numeric(18, 2)::text as value
    from radcore.stock_movements where item_id = $1 and location_id = $2`, [itemId, locationId])).rows[0];
  const entryOf = (at: At, receiptId: string) => run(async (ctx) => {
    const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: DATE, kind: 'goods_receipt' } });
    const id = page.items.find((e) => e.source.id === receiptId && e.reversesEntryId === null)?.id ?? '';
    return (await journalEntryById(ctx, { id })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`);
  }, at.staff);
  const unitsOf = async (itemId: string) => (await pool.query<{ serial_no: string; ownership: string; condition: string; location_id: string | null }>(
    'select serial_no, ownership, condition, location_id from radcore.units where item_id = $1 order by serial_no', [itemId])).rows;

  it('asks before taking a supplier’s challan number that another of their receipts has (RAD-278 D-098)', async () => {
    const at = await setup({ rate: '100', ordered: '5' });
    const arrival = { businessDate: DATE, locationId: at.stores, rejectsLocationId: at.rejects, notes: null,
      lines: [{ orderLineId: at.po.lineId, received: q('1') }] };
    const add = (supplierRef: string, sameRefOk?: boolean) => code(run((ctx) => addReceipt(ctx, { orderId: at.po.id, ...arrival, supplierRef,
      ...(sameRefOk === undefined ? {} : { sameRefOk }) }), at.staff));
    const first = await run((ctx) => addReceipt(ctx, { orderId: at.po.id, ...arrival, supplierRef: 'DC 77' }), at.staff);
    expect(await add('dc77')).toBe('same_supplier_ref');
    expect(await add('dc77', true)).toBe('ok');
    // Saving a draft again with its own number asks nothing; changing it to a taken one does.
    const change = (supplierRef: string) => code(run((ctx) => changeReceipt(ctx, { id: first.id, ...arrival, supplierRef }), at.staff));
    expect([await change('DC 77'), await add('DC-78'), await change('dc-78')]).toEqual(['ok', 'ok', 'same_supplier_ref']);
  });

  // F2 (RC-205): 3 scooters at the order rate of 62,000.00; QC accepts 2 and rejects 1, in one save. The reject is at
  // Rejected, damaged, so Stores averages 61,000.00, not v1's 61,200.00.
  it('posts F2: 2 accepted into Stores and 1 rejected into Rejected, at the PO rate, Cr Goods Received Not Billed', async () => {
    const s = (n: string) => `S-000${n}-${tag()}`;
    const [s1, s2, s3, s4, s5] = ['1', '2', '3', '4', '5'].map(s) as [string, string, string, string, string];
    const at = await setup({ serialised: true, rate: '62000', ordered: '3', stock: { qty: '2', rate: '60000', serials: [s1, s2] } });
    const { id } = await arrive(at, '3');
    const posted = await inspect(at, id, { batches: [{ batchNo: null, accepted: q('2'), rejected: q('1') }], rejectReason: 'Dented panel',
      serials: [{ serialNo: s3, chassisNo: null, batchNo: null, rejected: false }, { serialNo: s4, chassisNo: null, batchNo: null, rejected: false },
        { serialNo: s5, chassisNo: null, batchNo: null, rejected: true }] });
    const r = await run((ctx) => getReceiptById(ctx, { id }), at.staff);
    const o = await run((ctx) => getOrderById(ctx, { id: at.po.id }), at.staff);
    expect(posted.number).toMatch(/^GRN\/\d{2}-\d{2}\/\d{5}$/);
    expect([r.status, r.value, r.lines.map((l) => [l.accepted, l.rejected, l.acceptedValue, l.rejectedValue, l.rejectReason])]).toEqual(['posted',
      '186000.00', [['2.000', '1.000', '124000.00', '62000.00', 'Dented panel']]]);
    expect(await entryOf(at, id)).toEqual(['Stock in Hand 124000.00 0.00', 'Stock in Hand 62000.00 0.00', 'Goods Received Not Billed 0.00 186000.00']);
    expect([await onHand(at.itemId, at.stores), await onHand(at.itemId, at.rejects)]).toEqual([{ qty: '4', value: '244000.00' },
      { qty: '1', value: '62000.00' }]);
    const units = await unitsOf(at.itemId);
    expect(units.filter((u) => [s3, s4, s5].includes(u.serial_no)).map((u) => [u.serial_no, u.condition, u.location_id])).toEqual([[s3, 'new', at.stores],
      [s4, 'new', at.stores], [s5, 'damaged', at.rejects]]);
    // Everything ordered has come in, so the PO is closed.
    expect([o.status, o.lines[0]?.received]).toEqual(['closed', '3.000']);
  });

  it('counts goods with no rejects place, asks for one only when something is rejected, and the database holds that too', async () => {
    const at = await setup({ rate: '100', ordered: '6' });
    const count = () => run((ctx) => addReceipt(ctx, { orderId: at.po.id, businessDate: DATE, locationId: at.stores, supplierRef: null,
      notes: null, lines: [{ orderLineId: at.po.lineId, received: q('3') }] }), at.staff).then((r) => r.id);
    const split = (accepted: string, rejected: string) => ({ batches: [{ batchNo: null, accepted: q(accepted), rejected: q(rejected) }],
      serials: [], rejectReason: rejected === '0' ? null : 'Dented' });
    const post = (id: string, qc: ReturnType<typeof split>, rejectsLocationId?: string) => run(async (ctx) => {
      const lineId = (await getReceiptById(ctx, { id })).lines[0]?.id ?? '';
      return postReceipt(checker(ctx), { id, lines: [{ lineId, ...qc }], ...(rejectsLocationId === undefined ? {} : { rejectsLocationId }) });
    }, at.staff);
    const read = (id: string) => run((ctx) => getReceiptById(ctx, { id }), at.staff);

    const clean = await count();
    await post(clean, split('3', '0'));
    expect(await read(clean)).toMatchObject({ status: 'posted', rejectsLocationId: null, rejectsLocationName: null });

    const bad = await count();
    expect(await code(post(bad, split('2', '1')))).toBe('rejects_place_required');
    expect(await code(post(bad, split('2', '1'), at.stores))).toBe('not_a_rejects_place');
    // Round the service: the draft's line as a posting with a reject would leave it, then the header posted with no place.
    const raw = await pool.connect();
    try {
      await raw.query('begin');
      await raw.query("set local app.principal = 'system:test'");
      await raw.query(`update radcore.goods_receipt_lines set accepted = 2, rejected = 1, rate = 100, accepted_value = 200,
        rejected_value = 100, reject_reason = 'Dented', qc = '{}', accepted_movement_id = m.id, rejected_movement_id = m.id
        from (select id from radcore.stock_movements limit 1) m where receipt_id = $1`, [bad]);
      await expect(raw.query(`update radcore.goods_receipts set status = 'posted', number = $2, value = 300 where id = $1`,
        [bad, `GRN/RAW/${tag()}`])).rejects.toMatchObject({ constraint: 'ck_goods_receipts_rejects_place' });
    } finally {
      await raw.query('rollback');
      raw.release();
    }
    await post(bad, split('2', '1'), at.rejects);
    expect(await read(bad)).toMatchObject({ status: 'posted', rejectsLocationId: at.rejects });
    expect(await onHand(at.itemId, at.rejects)).toEqual({ qty: '1', value: '100.00' });
  });

  it('refuses the check by whoever recorded or last changed the arrival (same_person)', async () => {
    const at = await setup({ rate: '200', ordered: '2' });
    const { id } = await arrive(at, '2');
    // The line is read as it stands: a change rewrites it.
    const post = (as: Principal) => code(run(async (ctx) => {
      const lineId = (await getReceiptById(ctx, { id })).lines[0]?.id ?? '';
      return postReceipt(ctx, { id, lines: [{ lineId, batches: [{ batchNo: null, accepted: q('2'), rejected: q('0') }], rejectReason: null, serials: [] }] });
    }, as));
    const other = (): Principal => ({ ...(at.staff as Extract<Principal, { kind: 'user' }>), userId: randomUUID() });
    const changer = other();
    expect(await post(at.staff)).toBe('same_person');
    await run((ctx) => changeReceipt(ctx, { id, businessDate: DATE, locationId: at.stores, supplierRef: null, notes: null,
      lines: [{ orderLineId: at.po.lineId, received: q('2') }] }), changer);
    expect([await post(changer), await post(at.staff), await post(other())]).toEqual(['same_person', 'same_person', 'ok']);
  });

  it('keeps a draft’s rejects place when a change leaves it out', async () => {
    const at = await setup({ rate: '100', ordered: '3' });
    const { id } = await arrive(at, '2');
    await run((ctx) => changeReceipt(ctx, { id, businessDate: DATE, locationId: at.stores, supplierRef: null, notes: null,
      lines: [{ orderLineId: at.po.lineId, received: q('3') }] }), at.staff);
    expect((await run((ctx) => getReceiptById(ctx, { id }), at.staff)).rejectsLocationId).toBe(at.rejects);
  });

  // §6: a serial already sold is refused by name, as is one already in stock; one that went back to its supplier comes in.
  it('refuses a sold serial (serial_sold) and one in stock (serial_in_stock)', async () => {
    const [held, sold] = [`S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serialised: true, rate: '62000', ordered: '2', stock: { qty: '2', rate: '60000', serials: [held, sold] } });
    const batchId = (await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1', [at.itemId])).rows[0]?.id ?? '';
    // A sale of it, delivered on a line (RA008), so it's the customer's.
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, outs: [{ itemId: at.itemId,
      locationId: at.stores, qty: q('1'), sourceLineId: randomUUID(), batches: [{ batchId, qty: q('1') }], units: [{ serialNo: sold }] }] }), at.staff);
    const { id } = await arrive(at, '1');
    const one = (serialNo: string) => code(inspect(at, id, { batches: [{ batchNo: null, accepted: q('1'), rejected: q('0') }], rejectReason: null,
      serials: [{ serialNo, chassisNo: null, batchNo: null, rejected: false }] }));
    expect([await one(sold), await one(held)]).toEqual(['serial_sold', 'serial_in_stock']);
    // Written without its hyphen, sold or in stock, it is taken for the same number and refused (D-065).
    expect([await one(sold.replace('-', '')), await one(held.replace('-', ''))]).toEqual(['serial_written_differently', 'serial_written_differently']);
  });

  // F21 and RC-028: one line in the supplier's two lots, and another supplier's own L1, kept apart as two batches; goods
  // that name no lot take the receipt's number as their batch.
  it('receives F21’s lots as the supplier’s batches, two suppliers’ L1 as two, and an unnamed lot under the GRN number', async () => {
    const at = await setup({ rate: '200', ordered: '10' });
    const { id } = await arrive(at, '10');
    await inspect(at, id, { batches: [{ batchNo: 'L1', accepted: q('6'), rejected: q('0') }, { batchNo: 'l-2', accepted: q('4'), rejected: q('0') }],
      rejectReason: null, serials: [] });
    const other = await at.order(at.otherSupplierId, '3');
    const { id: second } = await arrive(at, '3', other);
    const { number } = await inspect(at, second, { batches: [{ batchNo: 'L1', accepted: q('2'), rejected: q('0') },
      { batchNo: null, accepted: q('1'), rejected: q('0') }], rejectReason: null, serials: [] });
    const batches = (await pool.query<{ supplier_id: string; batch_no: string }>(
      'select supplier_id, batch_no from radcore.batches where item_id = $1 order by batch_no, supplier_id', [at.itemId])).rows;
    const who = (b: { supplier_id: string }) => (b.supplier_id === at.supplierId ? 'A' : 'B');
    expect(batches.map((b) => `${who(b)} ${b.batch_no}`).toSorted()).toEqual([`B ${number}`, 'A L1', 'B L1', 'A l-2'].toSorted());
    expect(await entryOf(at, id)).toEqual(['Stock in Hand 2000.00 0.00', 'Goods Received Not Billed 0.00 2000.00']);
  });

  // e2e-playwright on #373: a posted receipt read through the real handler, whose output check holds it to the contract.
  // Its batches carry their real ids, from its two movements; a draft's read the same way has none.
  it('reads a draft and a posted receipt through the route, the posted one’s batches with their ids', async () => {
    const at = await setup({ rate: '200', ordered: '3' });
    const { id } = await arrive(at, '3');
    const cfg = loadConfig(testSettings(), 'api');
    const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db, authenticate: async () => at.staff, routes: purchasingRoutes }),
      0, '127.0.0.1');
    const read = async () => {
      const sent = requestFor(getGoodsReceipt, { id });
      const res = await fetch(`http://127.0.0.1:${server.port}${sent.path}`, { headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin' } });
      return { status: res.status, body: (await res.json()) as { lines?: { batches: { batchId: string; batchNo: string; accepted: string; rejected: string }[] }[] } };
    };
    try {
      const draft = await read();
      await inspect(at, id, { batches: [{ batchNo: 'L1', accepted: q('2'), rejected: q('0') }, { batchNo: 'L2', accepted: q('0'), rejected: q('1') }],
        rejectReason: 'Torn bag', serials: [] });
      const posted = await read();
      const ids = (await pool.query<{ id: string; batch_no: string }>('select id, batch_no from radcore.batches where item_id = $1', [at.itemId])).rows;
      const idOf = (no: string) => ids.find((b) => b.batch_no === no)?.id;
      expect([draft.status, draft.body.lines?.[0]?.batches]).toEqual([200, []]);
      expect([posted.status, posted.body.lines?.[0]?.batches]).toEqual([200, [
        { batchId: idOf('L1'), batchNo: 'L1', accepted: '2.000', rejected: '0.000' }, { batchId: idOf('L2'), batchNo: 'L2', accepted: '0.000', rejected: '1.000' }]]);
    } finally {
      await server.stop();
    }
  });

  // e2e-3 on #723: a chassis number already on another unit is the unique index's refusal; through the route it reads chassis_taken,
  // not "someone else changed this at the same time" (the service call meets the raw database error, the route maps it).
  it('answers a chassis number already on another unit with chassis_taken through the route', async () => {
    const at = await setup({ serialised: true, chassis: true, rate: '200', ordered: '2' });
    const serial = (n: string, chassisNo: string) => ({ serialNo: `S${n}-${tag()}`, chassisNo, batchNo: null, rejected: false });
    const chassisNo = `CH${tag()}`;
    const first = await arrive(at, '1');
    await inspect(at, first.id, { batches: [{ batchNo: null, accepted: q('1'), rejected: q('0') }], rejectReason: null, serials: [serial('1', chassisNo)] });
    const second = await arrive(at, '1');
    const lineId = (await run((ctx) => getReceiptById(ctx, { id: second.id }), at.staff)).lines[0]?.id ?? '';
    const cfg = loadConfig(testSettings(), 'api');
    // Someone other than the recorder checks it (D-029).
    const checking = { ...(at.staff as Extract<Principal, { kind: 'user' }>), userId: randomUUID() };
    const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db, authenticate: async () => checking, routes: purchasingRoutes }),
      0, '127.0.0.1');
    try {
      const sent = requestFor(postGoodsReceipt, { id: second.id, lines: [{ lineId, batches: [{ batchNo: null, accepted: q('1'), rejected: q('0') }],
        rejectReason: null, serials: [serial('2', chassisNo)] }] });
      const res = await fetch(`http://127.0.0.1:${server.port}${sent.path}`, { method: sent.method, body: sent.body ?? '',
        headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'idempotency-key': randomUUID() } });
      expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([422, 'chassis_taken']);
    } finally {
      await server.stop();
    }
  });

  // §5: no more than ordered, counting the PO line's other receipts, drafts included, with no tolerance.
  it('refuses more than ordered (over_ordered), counting the line’s other receipts', async () => {
    const at = await setup({ rate: '200', ordered: '5' });
    const over = await code(arrive(at, '6'));
    await arrive(at, '3');
    expect([over, await code(arrive(at, '3')), await code(arrive(at, '2'))]).toEqual(['over_ordered', 'over_ordered', 'ok']);
  });

  // §6: cancelled by its mirror while nothing on it has moved on, the PO open again and its received back; refused once
  // its goods have gone (receipt_in_use).
  it('cancels a receipt, its PO open again, and refuses once its goods have moved on (receipt_in_use)', async () => {
    const at = await setup({ rate: '200', ordered: '4' });
    const qc = { batches: [{ batchNo: 'L1', accepted: q('4'), rejected: q('0') }], rejectReason: null, serials: [] };
    const { id } = await arrive(at, '4');
    await inspect(at, id, qc);
    const closed = (await run((ctx) => getOrderById(ctx, { id: at.po.id }), at.staff)).status;
    await run((ctx) => cancelReceiptNow(ctx, { id, businessDate: DATE, reason: 'Entered against the wrong order' }), at.staff);
    const o = await run((ctx) => getOrderById(ctx, { id: at.po.id }), at.staff);
    const { id: again } = await arrive(at, '4');
    await inspect(at, again, qc);
    const batch = (await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1', [at.itemId])).rows[0]?.id ?? '';
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, outs: [{ itemId: at.itemId,
      locationId: at.stores, qty: q('3'), batches: [{ batchId: batch, qty: q('3') }] }] }), at.staff);
    const late = await code(run((ctx) => cancelReceiptNow(ctx, { id: again, businessDate: DATE, reason: 'Too late' }), at.staff));
    expect([closed, o.status, o.lines[0]?.received, (await run((ctx) => getReceiptById(ctx, { id }), at.staff)).status, late])
      .toEqual(['closed', 'placed', '0.000', 'cancelled', 'receipt_in_use']);
  });

  // The architect on RAD-137, E7: a PO's received count is every posted receipt's, whoever made it. A stores user at
  // `own` scope, who made the PO, still can't receive past what a colleague's receipt brought in; and received.ts
  // answers only quantities and ids, never a receipt's fields.
  it('counts a colleague’s receipt against an own-scope user’s draft (over_ordered), and answers only quantities and ids', async () => {
    const at = await setup({ rate: '200', ordered: '5' });
    const own: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS, ...(at.staff.kind === 'user' && at.staff.role !== undefined
      ? { role: at.staff.role } : {}), ownScope: ['purchasing:read', 'purchasing:write', 'inward:write', 'inward:qc'] };
    const po = await at.order(at.supplierId, '5').then(async (p) => p);
    // The colleague (all scope) brings in 3 against a PO the own-scope user made.
    const mine = await run(async (ctx) => {
      const { id } = await addOrder(ctx, { supplierId: at.supplierId, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId: at.itemId, qty: q('5'), rate: unitPriceString().parse('200') }] });
      await placeOrder(ctx, { id });
      return { id, lineId: (await getOrderById(ctx, { id })).lines[0]?.id ?? '' };
    }, own);
    const { id } = await arrive(at, '3', mine);
    await inspect(at, id, { batches: [{ batchNo: null, accepted: q('3'), rejected: q('0') }], rejectReason: null, serials: [] });
    const draftAs = (received: string) => code(run((ctx) => addReceipt(ctx, { orderId: mine.id, businessDate: DATE, locationId: at.stores,
      rejectsLocationId: at.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: mine.lineId, received: q(received) }] }), own));
    const shapes = await run(async (ctx) => {
      const got = await receivedOf(ctx, [mine.lineId, po.lineId], { drafts: false });
      const named = await linesReceived(ctx, [mine.lineId, po.lineId]);
      const keys = [...got.keys()].toSorted();
      return { keys, values: keys.map((k) => got.get(k)?.toFixed(3)), named: [...named] };
    }, own);
    expect([await draftAs('3'), await draftAs('2')]).toEqual(['over_ordered', 'ok']);
    expect(shapes).toEqual({ keys: [mine.lineId, po.lineId].toSorted(), values: [mine.lineId, po.lineId].toSorted()
      .map((k) => (k === mine.lineId ? '3.000' : '0.000')), named: [mine.lineId] });
  });

  // The architect on RAD-137 (1): a PO closed short, with its reason, stays closed when its receipt is cancelled.
  it('leaves a PO closed short closed when its receipt is cancelled', async () => {
    const at = await setup({ rate: '200', ordered: '4' });
    const { id } = await arrive(at, '2');
    await inspect(at, id, { batches: [{ batchNo: null, accepted: q('2'), rejected: q('0') }], rejectReason: null, serials: [] });
    await run((ctx) => closeOrder(ctx, { id: at.po.id, reason: 'The rest isn’t coming' }), at.staff);
    await run((ctx) => cancelReceiptNow(ctx, { id, businessDate: DATE, reason: 'Entered in error' }), at.staff);
    const o = await run((ctx) => getOrderById(ctx, { id: at.po.id }), at.staff);
    expect([o.status, o.closedReason, o.lines[0]?.received]).toEqual(['closed', 'The rest isn’t coming', '0.000']);
  });

  // §5 and #340's owed check: a placed PO keeps what has come in: no line below it, and no cancelling once goods came.
  it('keeps a PO line at or above what has come in (po_received), and refuses to cancel it once goods have', async () => {
    const at = await setup({ rate: '200', ordered: '5' });
    const { id } = await arrive(at, '3');
    await inspect(at, id, { batches: [{ batchNo: null, accepted: q('3'), rejected: q('0') }], rejectReason: null, serials: [] });
    const change = (qty: string) => code(run((ctx) => changeOrder(ctx, { id: at.po.id, supplierId: at.supplierId, businessDate: DATE,
      expectedBy: null, notes: null, lines: [{ itemId: at.itemId, qty: q(qty), rate: unitPriceString().parse('200') }] }), at.staff));
    const below = await change('2');
    const fine = await change('4');
    const lineAfter = (await run((ctx) => getOrderById(ctx, { id: at.po.id }), at.staff)).lines[0];
    expect([below, fine, lineAfter?.id, lineAfter?.qty, await code(run((ctx) => cancelOrder(ctx, { id: at.po.id, reason: 'Not needed' }), at.staff))])
      .toEqual(['po_received', 'ok', at.po.lineId, '4.000', 'po_received']);
  });

  // ADR-006 §1 for a document whose number names a batch (the architect on RAD-141): while another save holds the item's
  // stock, the receipt waits on it holding neither the journal's turn nor GRN's.
  it('waits for its stock before it takes the journal and GRN turns', async () => {
    const at = await setup({ rate: '200', ordered: '2', stock: { qty: '1', rate: '200' } });
    const { id } = await arrive(at, '2');
    const lineId = (await run((ctx) => getReceiptById(ctx, { id }), at.staff)).lines[0]?.id ?? '';
    const holder = await su.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from radcore.stock_positions where item_id = $1 and location_id = $2 for update', [at.itemId, at.stores]);
      const pid = (await holder.query<{ pid: number }>('select pg_backend_pid() pid')).rows[0]?.pid;
      const posting = code(run((ctx) => postReceipt(checker(ctx), { id, lines: [{ lineId, batches: [{ batchNo: null, accepted: q('2'), rejected: q('0') }],
        rejectReason: null, serials: [] }] }), at.staff));
      await vi.waitFor(async () => expect((await su.query<{ n: number }>(
        'select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows[0]?.n).toBe(1), { timeout: 10_000 });
      // The one waiter on this test's own stock row is the receipt: the turns it holds, not whether they're free.
      const waiter = (await su.query<{ pid: number }>('select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows[0]?.pid;
      const held = await turnsHeldBy(su, waiter, [JOURNAL_SERIES.key, RECEIPT_SERIES.key]);
      await holder.query('commit');
      expect([held, await posting]).toEqual([0, 'ok']);
    } finally {
      await holder.query('rollback').catch(() => undefined);
      holder.release();
    }
  });
});
