// RAD-117 (M3-13; ADR-007 §5; RC-122, RC-127; the architect's rulings) on a real PostgreSQL, as the runtime login:
// vehicle bookings. A booking holds one unit for a confirmed order line of quantity 1, and takes its advance as a
// receipt held for it. The hold ends when the line is done, whatever serial leaves from wherever; the order can't be
// rewritten, cancelled or closed short around it. Cancelling says what becomes of what's left: all of it needs
// bookings:refund_full, part bookings:refund_part, judged under the booking's lock with waiting refunds counted. Each
// test makes its own party, item, places and units.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, allocatePayment, openFinancialYear, paidOf, reverseAllocation, setCreditTerms, setCompanyProfile } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { captureEnquiry } from '@radcore/lib-crm';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, loadConfig, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addAdvance, addBooking, addDelivery, addDeliveryReturn, addInvoice, addOrder, cancelBookingNow, cancelDeliveryNow, cancelDeliveryReturnNow, chooseUnit, cancelInvoiceNow, cancelOrderNow, changeOrder, closeOrderNow,
  confirmOrderNow, getBookingById, getDeliveryById, getOrderById, listBookable, listBookingsPage, listTestRidesPage, postDeliveryNow, postInvoiceNow,
  postDeliveryReturnNow, closeQuoteNow, dropQuote, quoteFromLead, recordRide, refundBookingNow, saveChecklist, scheduleRide, sendQuoteNow,
} from '@radcore/lib-sales';
import { addBookingAdvance } from '@radcore/lib-sales/contract';
import { addCategory, addItem, addPlace, listUnitsPage, postUnitEvents } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import salesRoutes from '../apps/api/src/routes/sales.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'deliveries:cancel', 'invoices:write', 'bookings:read', 'bookings:write', 'leads:read', 'leads:write',
  'parties:write', 'parties:manage', 'items:write', 'locations:write', 'cost:read', 'gst:write'];
const COMPANY = { legalName: 'Radboards Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: 'Plot 4, Bhosari MIDC', addressLine2: null,
  city: 'Pune', pincode: '411019', reason: 'Bookings in a test' };
const FULL = 'bookings:refund_full';
const PART = 'bookings:refund_part';
const person = (extra: string[] = [], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: [...KEYS, ...extra], ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const m = (s: string) => moneyString().parse(s);
const mobile = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the booking tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('vehicle bookings', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  beforeAll(() => owners(su, staff));
  const db = createDatabase(pool);
  // An order is confirmed only once the company's profile is saved; this file's must not depend on another's.
  beforeAll(async () => {
    await run((ctx) => setCompanyProfile(ctx, COMPANY));
  });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const staff = person([FULL, PART]);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const failure = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? `${e.code}${e.code === 'forbidden' ? `: ${e.message}` : ''}` : String(e)));
  const systemId = async (key: string) => (await su.query<{ id: string }>('select id from radcore.accounts where system_key = $1', [key])).rows[0]?.id ?? '';
  const unit = async (serialNo: string) => (await su.query<{ promised_to: string | null; ownership: string }>(
    'select promised_to, ownership from radcore.units where serial_no = $1', [serialNo])).rows[0];

  /** A customer, a serialised scooter, two stores each holding units of it, and confirmed orders of quantity `qty`. */
  async function setup(o: { serials: string[]; elsewhere?: string[]; qty?: string; orders?: number }) {
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: '1 Main Road', addressLine2: null, city: 'Pune', pincode: '411001' });
      await setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: m('10000000'), reason: 'Test' });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      // Eight bytes, not tag()'s three: books-check and purchase-bills make B- SKUs of three in the same database, and
      // a collision answered sku_taken here (RAD-76).
      const { id: itemId } = await addItem(ctx, { sku: `B-${randomBytes(8).toString('hex').toUpperCase()}`, name: 'Electric scooter', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: true, hasChassis: false, purchasePrice: unitPriceString().parse('50000') });
      const places = [];
      for (const serials of [o.serials, o.elsewhere ?? []]) {
        const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
        if (serials.length > 0) {
          await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: placeId,
            qty: q(String(serials.length)), rate: unitPriceString().parse('50000'), batches: [{ batchNo: 'B1', qty: q(String(serials.length)) }],
            units: serials.map((serialNo) => ({ serialNo })) }] });
        }
        places.push(placeId);
      }
      return { partyId, itemId, placeId: places[0] ?? '', otherPlaceId: places[1] ?? '' };
    });
    await priceListFrom(su, DATE, { [made.itemId]: '70000' }, { partyId: made.partyId });
    const lines = [];
    for (let n = 0; n < (o.orders ?? 1); n += 1) {
      lines.push(await run(async (ctx) => {
        const { id: orderId } = await addOrder(ctx, { partyId: made.partyId, businessDate: DATE, notes: null, lines: [{ itemId: made.itemId,
          qty: q(o.qty ?? '1'), rate: unitPriceString().parse('70000'), discountPercent: percentString({ max: '100' }).parse('0') }] });
        await confirmOrderNow(ctx, { id: orderId });
        return { orderId, orderLineId: (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '' };
      }));
    }
    return { ...made, lines };
  }
  const batchOf = async (itemId: string, placeId: string) => (await su.query<{ id: string }>(
    'select b.id from radcore.batches b join radcore.stock_movement_batches mb on mb.batch_id = b.id join radcore.stock_movements sm on sm.id = mb.movement_id where b.item_id = $1 and sm.location_id = $2 limit 1',
    [itemId, placeId])).rows[0]?.id ?? '';
  const book = async (orderLineId: string, serialNo: string, amount: string, o: { leadId?: string; as?: Principal; account?: string } = {}) =>
    run(async (ctx) => addBooking(ctx, { orderLineId, serialNo, ...(o.leadId === undefined ? {} : { leadId: o.leadId }),
      advance: { amount: m(amount), accountId: o.account ?? await systemId('bank'), businessDate: DATE } }), o.as);
  const deliver = async (at: { itemId: string }, line: { orderId: string; orderLineId: string }, placeId: string, serial: string) => {
    const batchId = await batchOf(at.itemId, placeId);
    const { id } = await run((ctx) => addDelivery(ctx, { orderId: line.orderId, locationId: placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: line.orderLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [serial] }] }));
    await run((ctx) => postDeliveryNow(ctx, { id }));
    return id;
  };
  const leadOf = async (owner: Principal) => (await run((ctx) => captureEnquiry(ctx, { phone: mobile(), source: 'manual' }), owner)).id ?? '';
  /** A file as the upload check left it, written as the system (the stamp trigger needs a principal). */
  const fileOf = async (kind: string, status = 'ready') => {
    const id = randomUUID();
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
        values ($1, $2, $3, 'f.png', 'image/png', 2048, $4)`, [id, kind, `${kind}/${id}`, status]);
      await c.query('commit');
    } finally {
      c.release();
    }
    return id;
  };
  /** A request through the API, so a refusal is checked as declared on its route, not answered as a 500. */
  const http = async (method: string, path: string, body: unknown) => {
    const config = loadConfig(testSettings(), 'api');
    const app = createApp(config, { info: () => undefined, error: () => undefined }, { db, authenticate: async () => staff, routes: salesRoutes });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', origin: config.publicOrigin, 'idempotency-key': randomUUID() } });
      return [res.status, (await res.json() as { code?: string }).code ?? 'ok'];
    } finally {
      await server.stop();
    }
  };

  it('keeps a delivered booking’s checklist, each file a ready upload of its own kind; the invoice never waits for it (RC-208)', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const line = at.lines[0] ?? { orderId: '', orderLineId: '' };
    const { id } = await book(line.orderLineId, booked, '10000');
    const [photo, note] = [await fileOf('delivery_photo'), await fileOf('delivery_note')];
    const save = (o: { photoId?: string | null; noteId?: string | null; briefed?: boolean } = {}) => run((ctx) => saveChecklist(ctx, { id,
      inspected: true, briefed: o.briefed ?? true, warrantyRegistered: true, photoId: o.photoId === undefined ? photo : o.photoId,
      noteId: o.noteId === undefined ? note : o.noteId }));
    expect(await failure(save())).toBe('wrong_status');
    const deliveryId = await deliver(at, line, at.placeId, booked);
    // An import CSV can't stand in for the photo, nor a photo for the signed note; a file still being checked waits.
    expect(await http('PUT', `/sales/bookings/${id}/checklist`, { inspected: true, briefed: true, warrantyRegistered: true,
      photoId: await fileOf('statement'), noteId: note })).toEqual([422, 'wrong_file_kind']);
    expect(await failure(save({ noteId: photo }))).toBe('wrong_file_kind');
    expect(await failure(save({ photoId: await fileOf('delivery_photo', 'pending') }))).toBe('not_ready');
    expect(await save({ briefed: false, noteId: null })).toEqual({ complete: false });
    const incomplete = () => run(async (ctx) => (await listBookingsPage(ctx, { filter: { orderId: line.orderId, checklist: 'incomplete' }, limit: 10 }))
      .items.map((b) => b.id));
    expect(await incomplete()).toEqual([id]);
    // The invoice posts with the checklist incomplete.
    await run(async (ctx) => {
      const deliveryLineId = (await getDeliveryById(ctx, { id: deliveryId })).lines[0]?.id ?? '';
      const { id: invoiceId } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId, qty: q('1') }] });
      await postInvoiceNow(ctx, { id: invoiceId });
    });
    expect(await save()).toEqual({ complete: true });
    expect([(await run((ctx) => getBookingById(ctx, { id }))).checklist, await incomplete()]).toEqual([{ inspected: true, briefed: true,
      warrantyRegistered: true, photoId: photo, noteId: note, complete: true }, []]);
  });

  it('takes test rides on our demo units only, several to a unit; each records its outcome once', async () => {
    const [demo, fresh] = [`S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: [demo, fresh] });
    await run((ctx) => postUnitEvents(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      changes: [{ kind: 'condition_changed', itemId: at.itemId, serialNo: demo, condition: 'demo' }] }));
    const lead = (await run((ctx) => captureEnquiry(ctx, { phone: mobile(), source: 'manual', name: 'Asha Rao' }), staff)).id ?? '';
    const ride = (serialNo: string, o: { leadId?: string; as?: Principal; at?: string } = {}) => run((ctx) => scheduleRide(ctx,
      { leadId: o.leadId ?? lead, itemId: at.itemId, serialNo, scheduledAt: o.at ?? '2026-11-16T05:30:00.000Z' }), o.as);
    expect(await failure(ride(fresh))).toBe('not_demo');
    expect(await failure(ride('NO-SUCH'))).toBe('not_demo');
    // Another seller's lead, for one who sees only their own.
    expect(await failure(ride(demo, { as: person([], ['leads:read', 'bookings:write']) }))).toBe('not_found');
    // Far ahead, so it's still to come whenever the suite runs.
    const later = await ride(demo, { at: '2099-01-01T09:00:00.000Z' });
    const first = await ride(demo);
    const again = await ride(demo);
    const record = (id: string, outcome: 'liked' | 'cancelled') => failure(run((ctx) => recordRide(ctx, { id, outcome })));
    // A ride still to come can only be called off (auditor-2's note on #292).
    expect([await record(first.id, 'liked'), await record(first.id, 'cancelled'), await record(again.id, 'cancelled'),
      await record(later.id, 'liked')]).toEqual(['ok', 'wrong_status', 'ok', 'wrong_status']);
    const rides = await run((ctx) => listTestRidesPage(ctx, { filter: { leadId: lead }, limit: 10 }));
    expect(rides.items.map((r) => [r.id, r.outcome])).toEqual(expect.arrayContaining([[first.id, 'liked'], [again.id, 'cancelled']]));
    expect(rides.items.at(-1)).toMatchObject({ id: later.id, outcome: null, doneAt: null });
    // Each row names the model and the lead (RAD-117's labels): the lead's name only for a reader who may open it.
    const { rows: [item] } = await su.query<{ sku: string; name: string }>('select sku, name from radcore.items where id = $1', [at.itemId]);
    expect(rides.items.map((r) => [r.sku, r.name, r.leadName])).toEqual(rides.items.map(() => [item?.sku, item?.name, 'Asha Rao']));
    const ownLeadsOnly = person([], ['leads:read']);
    const theirs = await run((ctx) => listTestRidesPage(ctx, { filter: { leadId: lead }, limit: 10 }), ownLeadsOnly);
    expect(theirs.items.map((r) => [r.sku, r.leadName])).toEqual(theirs.items.map(() => [item?.sku, null]));
    // Done needs an outcome, and an outcome a ride that's done, in the table too.
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await expect(c.query('update radcore.test_rides set done_at = now() where id = $1', [later.id])).rejects.toMatchObject({ code: '23514' });
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  const stageOf = async (leadId: string) => (await su.query<{ stage: string; follow_up_on: string | null }>(
    'select stage, follow_up_on::text from radcore.leads where id = $1', [leadId])).rows[0];

  it('lists rides to come soonest first, and past ones newest first (T2)', async () => {
    const unitNo = `DEMO-${tag()}`;
    const at = await setup({ serials: [unitNo], orders: 0 });
    await run((ctx) => postUnitEvents(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      changes: [{ kind: 'condition_changed', itemId: at.itemId, serialNo: unitNo, condition: 'demo' }] }));
    const leadId = await leadOf(staff);
    const ride = async (scheduledAt: string) => (await run((ctx) => scheduleRide(ctx,
      { leadId, itemId: at.itemId, serialNo: unitNo, scheduledAt }))).id;
    const [older, newer, sooner, later] = [await ride('2020-01-01T09:00:00Z'), await ride('2020-01-02T09:00:00Z'),
      await ride('2099-01-01T09:00:00Z'), await ride('2099-01-02T09:00:00Z')];
    const seen = async (when: 'upcoming' | 'past') => (await run((ctx) => listTestRidesPage(ctx, { filter: { itemId: at.itemId, when }, limit: 50 }))).items.map((r) => r.id);
    expect([await seen('upcoming'), await seen('past')]).toEqual([[sooner, later], [newer, older]]);
  });

  it('gives a ride’s lead a date to tell it by when it has no name, and neither for a lead the reader may not open (T3)', async () => {
    const unitNo = `DEMO-${tag()}`;
    const at = await setup({ serials: [unitNo], orders: 0 });
    await run((ctx) => postUnitEvents(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      changes: [{ kind: 'condition_changed', itemId: at.itemId, serialNo: unitNo, condition: 'demo' }] }));
    const leadId = await leadOf(staff);
    await run((ctx) => scheduleRide(ctx, { leadId, itemId: at.itemId, serialNo: unitNo, scheduledAt: '2099-01-01T09:00:00.000Z' }));
    const seen = async (as?: Principal) => (await run((ctx) => listTestRidesPage(ctx, { filter: { itemId: at.itemId }, limit: 50 }), as)).items
      .map((r) => [r.leadName, r.leadAt]);
    expect(await seen()).toEqual([[null, expect.any(String)]]);
    expect(await seen(person([], ['leads:read']))).toEqual([[null, null]]);
  });

  it('chases a booked customer quoted again, and stops once the quotation is declined or deleted (ADR-007 §12)', async () => {
    const serial = `Q-${tag()}`;
    const at = await setup({ serials: [serial] });
    const lead = await leadOf(staff);
    await book(at.lines[0]?.orderLineId ?? '', serial, '1000', { leadId: lead });
    const quote = () => run((ctx) => quoteFromLead(ctx, { id: lead, partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null,
      lines: [{ itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('70000'), discountPercent: percentString({ max: '100' }).parse('0') }] }));
    const due = async () => (await su.query<{ due: boolean }>(
      "select follow_up_on = (updated_at at time zone 'Asia/Kolkata')::date as due from radcore.leads where id = $1", [lead])).rows[0]?.due;

    const { quoteId } = await quote();
    expect(await due()).toBe(true);
    await run((ctx) => sendQuoteNow(ctx, { id: quoteId }));
    await run((ctx) => closeQuoteNow(ctx, { id: quoteId, outcome: 'declined' }));
    expect(await stageOf(lead)).toEqual({ stage: 'converted', follow_up_on: null });

    const again = await quote();
    expect(await due()).toBe(true);
    await run((ctx) => dropQuote(ctx, { id: again.quoteId }));
    expect(await stageOf(lead)).toEqual({ stage: 'converted', follow_up_on: null });
  });

  it('offers only what can be booked: a one-unit line with no booking, and the units promised to nobody, wherever they are (K1, K2)', async () => {
    const [a, b] = [`S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: [a], elsewhere: [b] });
    const line = at.lines[0]!;
    const orders = async () => (await run((ctx) => listBookable(ctx, { filter: { orderId: line.orderId }, limit: 50 }))).items;
    const free = async () => (await run((ctx) => listUnitsPage(ctx, { filter: { itemId: at.itemId, free: 'booking' }, limit: 50 }))).items
      .map((u) => u.serialNo).toSorted();
    expect((await orders()).map((o) => o.lines.map((l) => l.id))).toEqual([[line.orderLineId]]);
    expect(await free()).toEqual([a, b].toSorted());
    // Another seller, who sees only their own orders, is offered none of it.
    expect((await run((ctx) => listBookable(ctx, { filter: { orderId: line.orderId }, limit: 50 }), person([], ['sales:read']))).items).toEqual([]);
    await book(line.orderLineId, a, '1000');
    expect(await orders()).toEqual([]);
    expect(await free()).toEqual([b]);
  });

  it('leaves a delivered line out, though the rest of its order is still to go, and refuses to book it', async () => {
    const [a, b] = [`S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: [a, b], orders: 0 });
    const orderId = await run(async (ctx) => {
      const one = { itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('70000'), discountPercent: percentString({ max: '100' }).parse('0') };
      const { id } = await addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [one, one] });
      await confirmOrderNow(ctx, { id });
      return id;
    });
    const [gone, open] = (await run((ctx) => getOrderById(ctx, { id: orderId }))).lines.map((l) => l.id);
    await deliver(at, { orderId, orderLineId: gone! }, at.placeId, a);
    const offered = await run((ctx) => listBookable(ctx, { filter: { orderId }, limit: 50 }));
    expect(offered.items.flatMap((o) => o.lines.map((l) => l.id))).toEqual([open]);
    expect(await failure(book(gone!, b, '1000'))).toBe('wrong_status');
    await deliver(at, { orderId, orderLineId: open! }, at.placeId, b);
    expect((await run((ctx) => listBookable(ctx, { filter: { orderId }, limit: 50 }))).items).toEqual([]);
  });

  it('books a unit on a line of 1, holds it for the line and takes the advance; refuses what isn’t bookable', async () => {
    const s = [`S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: s, orders: 2 });
    const [a, b] = at.lines;
    const lead = await leadOf(staff);
    const made = await book(a?.orderLineId ?? '', s[0] ?? '', '25000', { leadId: lead });
    expect([made.number, made.receipt.status]).toEqual([expect.stringMatching(/^BK\//) as unknown, 'posted']);
    expect(await unit(s[0] ?? '')).toEqual({ promised_to: a?.orderLineId, ownership: 'ours' });
    expect((await run((ctx) => getBookingById(ctx, { id: made.id }))).advance).toEqual({ taken: '25000.00', left: '25000.00' });
    // Another advance may not be dated before its booking (the architect on RAD-117).
    expect(await failure(run(async (ctx) => addAdvance(ctx, { id: made.id, amount: m('1000'), accountId: await systemId('bank'),
      businessDate: '2026-11-14' })))).toBe('date_before_source');
    expect((await stageOf(lead))?.stage).toBe('converted');
    // The same line again, the same unit for another line, a unit that isn't there, and no advance.
    expect(await failure(book(a?.orderLineId ?? '', s[1] ?? '', '1000'))).toBe('line_booked');
    expect(await failure(book(b?.orderLineId ?? '', s[0] ?? '', '1000'))).toBe('unit_held');
    expect(await failure(book(b?.orderLineId ?? '', 'NO-SUCH', '1000'))).toBe('unit_unavailable');
    expect(await failure(book(b?.orderLineId ?? '', s[1] ?? '', '0'))).toBe('advance_required');
    const two = await setup({ serials: [`S-${tag()}`], qty: '2' });
    expect(await failure(book(two.lines[0]?.orderLineId ?? '', 'X', '1000'))).toBe('booking_one_unit');
  });

  it('finds a booking past the first page by its number or party, never by a phone, and only for who may see it (RAD-257)', async () => {
    const [mine, theirs] = [`S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: [mine] });
    const next = await setup({ serials: [theirs] });
    const { id } = await book(at.lines[0]?.orderLineId ?? '', mine, '1000');
    await book(next.lines[0]?.orderLineId ?? '', theirs, '1000');
    const phone = `+91${mobile()}`;
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.parties set phone = $2 from p where id = $1`, [at.partyId, phone]);
    const { number, partyName } = await run((ctx) => getBookingById(ctx, { id }));
    const find = async (filter: Record<string, unknown>, as?: Principal) =>
      (await run((ctx) => listBookingsPage(ctx, { filter, limit: 1 }), as)).items.map((b) => b.id);
    expect(await find({ search: partyName.toLowerCase() })).toEqual([id]);
    expect(await find({ search: number })).toEqual([id]);
    expect(await find({ search: partyName, dates: { to: '2026-01-01' } })).toEqual([]);
    expect(await find({ search: phone })).toEqual([]);
    expect(await find({ search: partyName }, person([], ['bookings:read']))).toEqual([]);
  });

  // RAD-117's labels: a booking's item by its SKU and name, in the list and on its page, as documents' lines are.
  it('names a booking’s item by its SKU and name, in the list and on its page', async () => {
    const s = [`S-${tag()}`];
    const at = await setup({ serials: s });
    const line = at.lines[0];
    const made = await book(line?.orderLineId ?? '', s[0] ?? '', '10000');
    const { rows: [item] } = await su.query<{ sku: string; name: string }>('select sku, name from radcore.items where id = $1', [at.itemId]);
    const listed = await run((ctx) => listBookingsPage(ctx, { filter: { orderId: line?.orderId ?? '' }, limit: 10 }));
    const shown = await run((ctx) => getBookingById(ctx, { id: made.id }));
    const ofParty = async (partyId: string) => (await run((ctx) => listBookingsPage(ctx, { filter: { partyId }, limit: 10 }))).items.map((b) => b.id);
    expect([await ofParty(at.partyId), await ofParty(randomUUID())]).toEqual([[made.id], []]);
    expect([listed.items.map((b) => [b.sku, b.name]), [shown.sku, shown.name]]).toEqual([[[item?.sku, item?.name]], [item?.sku, item?.name]]);
  });

  it('books a damaged unit only where stock.sell_damaged_units is on (auditor-2 on #286)', async () => {
    const damaged = `S-${tag()}`;
    const at = await setup({ serials: [damaged] });
    await run((ctx) => postUnitEvents(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      changes: [{ kind: 'condition_changed', itemId: at.itemId, serialNo: damaged, condition: 'damaged' }] }));
    // One transaction's ctx answers the setting, so the shared row is never changed under another test file.
    const withSetting = (on: boolean) => failure(run(async (ctx) => addBooking({ ...ctx, settings: new Settings([{ key: 'stock.sell_damaged_units', value: on }]) },
      { orderLineId: at.lines[0]?.orderLineId ?? '', serialNo: damaged, advance: { amount: m('1000'), accountId: await systemId('bank'), businessDate: DATE } })));
    expect([await withSetting(false), await withSetting(true)]).toEqual(['unit_unavailable', 'ok']);
  });

  it('ends the hold when the line is delivered with another serial from another place (RC-122)', async () => {
    const booked = `S-${tag()}`;
    const other = `S-${tag()}`;
    const at = await setup({ serials: [booked], elsewhere: [other] });
    const line = at.lines[0] ?? { orderId: '', orderLineId: '' };
    const { id } = await book(line.orderLineId, booked, '10000');
    await deliver(at, line, at.otherPlaceId, other);
    expect([(await unit(booked))?.promised_to, (await unit(other))?.ownership]).toEqual([null, 'customer']);
    expect((await run((ctx) => getBookingById(ctx, { id }))).status).toBe('delivered');
  });

  it('ends a booked line’s hold for someone who delivers it without any bookings key, and tells them nothing of the booking', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const line = at.lines[0] ?? { orderId: '', orderLineId: '' };
    const { id } = await book(line.orderLineId, booked, '10000');
    const deliverer: Principal = { kind: 'user', userId: randomUUID(), permissions: ['sales:read', 'deliveries:write'] };
    const batchId = await batchOf(at.itemId, at.placeId);
    const { id: deliveryId } = await run((ctx) => addDelivery(ctx, { orderId: line.orderId, locationId: at.placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: line.orderLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [booked] }] }), deliverer);
    const answer = await run((ctx) => postDeliveryNow(ctx, { id: deliveryId }), deliverer);
    expect(Object.keys(answer)).toEqual(['number']);
    expect([(await unit(booked))?.ownership, (await run((ctx) => getBookingById(ctx, { id }))).status]).toEqual(['customer', 'delivered']);
  });

  it('puts a cancelled delivery’s booking back, holding the unit that came back', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const line = at.lines[0] ?? { orderId: '', orderLineId: '' };
    const { id } = await book(line.orderLineId, booked, '10000');
    const deliveryId = await deliver(at, line, at.placeId, booked);
    await run((ctx) => cancelDeliveryNow(ctx, { id: deliveryId, businessDate: DATE, reason: 'Wrong scooter loaded' }));
    expect([(await run((ctx) => getBookingById(ctx, { id }))).status, (await unit(booked))?.promised_to]).toEqual(['booked', line.orderLineId]);
  });

  describe('a booked unit’s delivery returned before it’s invoiced', () => {
    // Choosing a unit dates its hold today.
    beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${DATE}T06:00:00Z`) }); });
    afterAll(() => { vi.useRealTimers(); });

    /** A posted return of one unit of a delivery into `rejects`. */
    const takeBack = async (at: { itemId: string; placeId: string }, deliveryId: string, rejects: string, serial: string) => {
      const batchId = await batchOf(at.itemId, at.placeId);
      return run(async (ctx) => {
        const { lines } = await getDeliveryById(ctx, { id: deliveryId });
        const made = await addDeliveryReturn(ctx, { deliveryId, locationId: rejects, businessDate: DATE, reason: 'Faulty', notes: null,
          lines: [{ deliveryLineId: lines[0]?.id ?? '', qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [serial], conditions: [{ serialNo: serial, condition: 'used' }] }] });
        await postDeliveryReturnNow(ctx, { id: made.id });
        return made.id;
      });
    };
    /** Booked with an advance, delivered, and returned into a rejects place. */
    async function returned(spares: string[] = []) {
      const booked = `S-${tag()}`;
      const at = await setup({ serials: [booked, ...spares] });
      const line = at.lines[0] ?? { orderId: '', orderLineId: '' };
      const { id } = await book(line.orderLineId, booked, '10000');
      const deliveryId = await deliver(at, line, at.placeId, booked);
      const rejects = (await run((ctx) => addPlace(ctx, { code: `R${tag()}`, name: `Rejects ${tag()}`, kind: 'rejected' }))).id;
      const returnId = await takeBack(at, deliveryId, rejects, booked);
      return { at, line, id, booked, returnId, rejects };
    }
    const now = async (id: string) => run((ctx) => getBookingById(ctx, { id }));
    const choose = (id: string, serialNo: string) => failure(run((ctx) => chooseUnit(ctx, { id, serialNo })));
    const cancelReturn = (returnId: string) => failure(run((ctx) => cancelDeliveryReturnNow(ctx, { id: returnId, businessDate: DATE, reason: 'Kept after all' })));

    it('is booked again with its advance and no unit, and can be cancelled with the whole refund', async () => {
      const { id, booked } = await returned();
      const b = await now(id);
      expect([b.status, b.serialNo, b.unitHeld, b.orderConfirmed, b.advance.left]).toEqual(['booked', booked, false, true, '10000.00']);
      await run(async (ctx) => cancelBookingNow(ctx, { id, businessDate: DATE, reason: 'Faulty scooter',
        refund: { amount: m('10000'), accountId: await systemId('bank') } }));
      const after = await now(id);
      expect([after.status, after.advance.left]).toEqual(['cancelled', '0.00']);
    });
    it('takes another unit, which is delivered and billed with the advance applied', async () => {
      const spare = `S-${tag()}`;
      const other = `S-${tag()}`;
      const { at, line, id, booked } = await returned([spare, other]);
      expect(await choose(id, booked)).toBe('place_not_sellable');
      await run((ctx) => postUnitEvents(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
        changes: [{ kind: 'reserved', itemId: at.itemId, serialNo: other, promisedTo: randomUUID() }] }));
      expect(await choose(id, other)).toBe('unit_held');
      expect(await choose(id, spare)).toBe('ok');
      expect([(await now(id)).unitHeld, (await unit(spare))?.promised_to]).toEqual([true, line.orderLineId]);
      expect(await choose(id, spare)).toBe('wrong_status');
      const deliveryId = await deliver(at, line, at.placeId, spare);
      const invoice = await run(async (ctx) => {
        const { lines } = await getDeliveryById(ctx, { id: deliveryId });
        const made = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: lines[0]?.id ?? '', qty: q('1') }] });
        await postInvoiceNow(ctx, { id: made.id });
        return made.id;
      });
      expect([(await now(id)).status, (await now(id)).serialNo, await paid(invoice)]).toEqual(['delivered', spare, '10000.00']);
    });
    it('is delivered with another unit without choosing one first, and shows that unit', async () => {
      const spare = `S-${tag()}`;
      const { at, line, id } = await returned([spare]);
      await deliver(at, line, at.placeId, spare);
      expect([(await now(id)).status, (await now(id)).serialNo]).toEqual(['delivered', spare]);
    });
    it('is delivered again when the return is cancelled, unless a unit has been chosen since', async () => {
      const kept = await returned();
      expect(await cancelReturn(kept.returnId)).toBe('ok');
      expect((await now(kept.id)).status).toBe('delivered');
      const spare = `S-${tag()}`;
      const chosen = await returned([spare]);
      expect(await choose(chosen.id, spare)).toBe('ok');
      expect(await cancelReturn(chosen.returnId)).toBe('booking_live');
    });
    it('names the unit going back out when an earlier return is cancelled after a later one', async () => {
      const spare = `S-${tag()}`;
      const { at, line, id, booked, returnId, rejects } = await returned([spare]);
      await takeBack(at, await deliver(at, line, at.placeId, spare), rejects, spare);
      expect(await cancelReturn(returnId)).toBe('ok');
      expect([(await now(id)).status, (await now(id)).serialNo]).toEqual(['delivered', booked]);
    });
  });

  it('refuses to close the order short, cancel it or rewrite its lines while a booking holds its unit', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const line = at.lines[0] ?? { orderId: '', orderLineId: '' };
    await book(line.orderLineId, booked, '10000');
    expect(await failure(run((ctx) => closeOrderNow(ctx, { id: line.orderId, reason: 'Customer changed mind' })))).toBe('booking_live');
    const refused = await run((ctx) => closeOrderNow(ctx, { id: line.orderId, reason: 'x' })).catch((e: unknown) => e);
    expect((refused as AppError).message).toBe('Line 1 has a vehicle booked on it: cancel its booking first, so its advance is explained');
    expect(await failure(run((ctx) => cancelOrderNow(ctx, { id: line.orderId, reason: 'Customer changed mind' })))).toBe('booking_live');
    expect(await failure(run((ctx) => changeOrder(ctx, { id: line.orderId, partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [{ itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('69000'), discountPercent: percentString({ max: '100' }).parse('0') }] }))))
      .toBe('booking_live');
    // The unit is still promised to a line that exists: the refused rewrite left the order's lines as they were.
    const [promised] = (await su.query<{ n: number }>('select count(*)::int n from radcore.units u join radcore.sales_order_lines l on l.id = u.promised_to where u.serial_no = $1',
      [booked])).rows;
    expect(promised?.n).toBe(1);
  });

  it('changes an order whose booking was cancelled, keeping the line’s id (RAD-278, D-101)', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const line = at.lines[0] ?? { orderId: '', orderLineId: '' };
    const { id } = await book(line.orderLineId, booked, '10000');
    await run((ctx) => cancelBookingNow(ctx, { id, businessDate: DATE, reason: 'Customer changed mind' }));
    await run((ctx) => changeOrder(ctx, { id: line.orderId, partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [{ itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('71000'), discountPercent: percentString({ max: '100' }).parse('0') }] }));
    const [kept] = (await su.query<{ id: string; rate: string }>('select id, rate from radcore.sales_order_lines where order_id = $1', [line.orderId])).rows;
    expect([kept?.id, Number(kept?.rate)]).toEqual([line.orderLineId, 71000]);
  });

  it('cancels with a reason: the unit is free, the lead is interested and due today, unless it has another live booking (RC-127)', async () => {
    const s = [`S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: s, orders: 2 });
    const lead = await leadOf(staff);
    const first = await book(at.lines[0]?.orderLineId ?? '', s[0] ?? '', '10000', { leadId: lead });
    const second = await book(at.lines[1]?.orderLineId ?? '', s[1] ?? '', '10000', { leadId: lead });
    expect(await run((ctx) => cancelBookingNow(ctx, { id: first.id, businessDate: DATE, reason: 'Went with another colour' })))
      .toEqual({ refunds: [], credit: '10000.00' });
    expect([(await unit(s[0] ?? ''))?.promised_to, (await stageOf(lead))?.stage]).toEqual([null, 'converted']);
    await run((ctx) => cancelBookingNow(ctx, { id: second.id, businessDate: DATE, reason: 'Moving to another city' }));
    expect(await stageOf(lead)).toEqual({ stage: 'interested', follow_up_on: DATE });
    const [note] = (await su.query<{ note: string }>("select note from radcore.lead_activities where lead_id = $1 and stage = 'interested'", [lead])).rows;
    expect(note?.note).toBe(`Booking ${second.number} cancelled: Moving to another city`);
  });

  it('cancels two bookings of one lead at once and resets the lead once; a make during a cancel leaves it converted', async () => {
    const s = [`S-${tag()}`, `S-${tag()}`, `S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: s, orders: 4 });
    const [l1, l2, l3, l4] = at.lines;
    const both = await leadOf(staff);
    const [a, b] = [await book(l1?.orderLineId ?? '', s[0] ?? '', '1000', { leadId: both }), await book(l2?.orderLineId ?? '', s[1] ?? '', '1000', { leadId: both })];
    await Promise.all([a, b].map((x) => run((ctx) => cancelBookingNow(ctx, { id: x.id, businessDate: DATE, reason: 'Both at once' }))));
    const resets = (await su.query<{ n: number }>("select count(*)::int n from radcore.lead_activities where lead_id = $1 and stage = 'interested'", [both])).rows[0];
    expect([(await stageOf(both))?.stage, resets?.n]).toEqual(['interested', 1]);
    const one = await leadOf(staff);
    const only = await book(l3?.orderLineId ?? '', s[2] ?? '', '1000', { leadId: one });
    await Promise.all([run((ctx) => cancelBookingNow(ctx, { id: only.id, businessDate: DATE, reason: 'Another on the way' })),
      book(l4?.orderLineId ?? '', s[3] ?? '', '1000', { leadId: one })]);
    expect((await stageOf(one))?.stage).toBe('converted');
  });

  /** A plain save's locks taken by hand (ADR-006 §1, the architect on RAD-115): the unit, then, once `save` waits on it,
   * the journal's series turn, as a delivery of that unit takes them. Answers how the turn and the save ended: with
   * §1's order `save` waits holding no series and both finish; one holding the journal's turn would deadlock (40P01). */
  async function againstUnitHolder(serialNo: string, save: () => Promise<string>): Promise<string[]> {
    const plain = await su.connect();
    try {
      await plain.query('begin');
      await plain.query("set local app.principal = 'system:test'");
      await plain.query('select 1 from radcore.units where serial_no = $1 for update', [serialNo]);
      const pid = (await plain.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid;
      let done = false;
      const saved = save().finally(() => { done = true; });
      const waiting = async () => (await su.query<{ n: number }>('select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
        [pid])).rows[0]?.n ?? 0;
      await vi.waitFor(async () => expect(done || await waiting() > 0).toBe(true), { timeout: 10_000 });
      const turn = await plain.query("select pg_advisory_xact_lock(hashtextextended('numbering.accounts.journal', 0))")
        .then(() => 'ok', (e: unknown) => String((e as { code?: string }).code ?? e));
      await plain.query(turn === 'ok' ? 'commit' : 'rollback');
      return [turn, await saved];
    } finally {
      plain.release();
    }
  }

  // A cancel with a refund releases its unit before the refund's series (the real gap this closes; mutation-checked).
  it('cancels with a refund while a delivery holds its unit, holding no series as it waits', async () => {
    const s = [`S-${tag()}`];
    const at = await setup({ serials: s });
    const made = await book(at.lines[0]?.orderLineId ?? '', s[0] ?? '', '10000');
    const bank = await systemId('bank');
    expect(await againstUnitHolder(s[0] ?? '', () => failure(run((ctx) => cancelBookingNow(ctx, { id: made.id, businessDate: DATE, reason: 'Test',
      refund: { amount: m('10000'), accountId: bank } }))))).toEqual(['ok', 'ok']);
  });

  // A booking with its advance takes its series (JV, RV, BK) only after its unit, so it meets a delivery, or a quick
  // bill's delivery, of that unit the same way (auditor-2 on #353, the architect's RAD-115 list).
  it('books a unit a delivery holds, holding no series as it waits, and takes its advance after', async () => {
    const s = [`S-${tag()}`];
    const at = await setup({ serials: s });
    expect(await againstUnitHolder(s[0] ?? '', () => failure(book(at.lines[0]?.orderLineId ?? '', s[0] ?? '', '10000')))).toEqual(['ok', 'ok']);
  });

  it('refunds all of what’s left only with refund_full, part with refund_part, and never more than is left', async () => {
    const s = [`S-${tag()}`, `S-${tag()}`, `S-${tag()}`];
    const at = await setup({ serials: s, orders: 3 });
    const bank = await systemId('bank');
    const [x, y, z] = await Promise.all(at.lines.map((l, n) => book(l.orderLineId, s[n] ?? '', '10000')));
    const partOnly = person([PART]);
    const neither = person();
    const cancel = (id: string, amount: string | null, as: Principal) => failure(run((ctx) => cancelBookingNow(ctx, { id, businessDate: DATE,
      reason: 'Test', ...(amount === null ? {} : { refund: { amount: m(amount), accountId: bank } }) }), as));
    expect(await cancel(x?.id ?? '', '10000', partOnly)).toBe('forbidden: You can’t refund all of what’s left. Ask an admin if you need to.');
    expect(await cancel(x?.id ?? '', '4000', neither)).toBe('forbidden: You can’t refund part of the advance. Ask an admin if you need to.');
    expect(await cancel(x?.id ?? '', '4000', partOnly)).toBe('ok');
    expect(await cancel(y?.id ?? '', '10000.01', staff)).toBe('exceeds_receipt');
    expect(await cancel(y?.id ?? '', null, neither)).toBe('ok');
    expect(await cancel(z?.id ?? '', '10000', staff)).toBe('ok');
    expect([(await run((ctx) => getBookingById(ctx, { id: x?.id ?? '' }))).advance.left, (await run((ctx) => getBookingById(ctx, { id: z?.id ?? '' }))).advance.left])
      .toEqual(['6000.00', '0.00']);
  });

  it('judges two part refunds at once one after the other, so the second needs refund_full (the architect’s rule 1)', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const { id } = await book(at.lines[0]?.orderLineId ?? '', booked, '100');
    await run((ctx) => cancelBookingNow(ctx, { id, businessDate: DATE, reason: 'Test' }));
    const bank = await systemId('bank');
    const partOnly = person([PART]);
    const refund = () => failure(run((ctx) => refundBookingNow(ctx, { id, amount: m('50'), accountId: bank, businessDate: DATE }), partOnly));
    expect((await Promise.all([refund(), refund()])).toSorted()).toEqual(['forbidden: You can’t refund all of what’s left. Ask an admin if you need to.', 'ok']);
  });

  it('counts a refund waiting for cash-limit approval as gone, so the rest needs refund_full (the architect’s rule 2)', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const { id } = await book(at.lines[0]?.orderLineId ?? '', booked, '100000');
    await run((ctx) => cancelBookingNow(ctx, { id, businessDate: DATE, reason: 'Test' }));
    // 60,000 in cash is past the day's limit for money paid out, so it waits for an owner.
    const cash = await systemId('cash');
    const waiting = await run((ctx) => refundBookingNow(ctx, { id, amount: m('60000'), accountId: cash, businessDate: DATE }));
    expect(waiting.refunds.map((r) => r.status)).toEqual(['pending_approval']);
    const partOnly = person([PART]);
    const bank = await systemId('bank');
    const rest = (as: Principal) => failure(run((ctx) => refundBookingNow(ctx, { id, amount: m('40000'), accountId: bank, businessDate: DATE }), as));
    expect(await rest(partOnly)).toBe('forbidden: You can’t refund all of what’s left. Ask an admin if you need to.');
    expect(await rest(staff)).toBe('ok');
  });

  it('refuses a lead the person may not open (not_found)', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const theirs = await leadOf(person([], ['leads:read', 'leads:write']));
    const mine = person([], ['leads:read', 'leads:write']);
    expect(await failure(book(at.lines[0]?.orderLineId ?? '', booked, '1000', { leadId: theirs, as: mine }))).toBe('not_found');
  });

  it('keeps an advance’s reference on its receipt, and refuses a card’s number (D-019)', async () => {
    const booked = `S-${tag()}`;
    const at = await setup({ serials: [booked] });
    const accountId = await systemId('bank');
    const advance = { amount: m('1000'), accountId, businessDate: DATE };
    const { id } = await run((ctx) => addBooking(ctx, { orderLineId: at.lines[0]?.orderLineId ?? '', serialNo: booked, advance: { ...advance, reference: 'UTR-1' } }));
    await run((ctx) => addAdvance(ctx, { id, ...advance, reference: 'CHQ-2' }));
    const kept = await su.query<{ reference: string }>('select reference from radcore.payments where held_for_id = $1 order by reference', [id]);
    expect(kept.rows.map((r) => r.reference)).toEqual(['CHQ-2', 'UTR-1']);
    // The route takes it: a contract that dropped it would lose it before the service.
    expect(addBookingAdvance.input.parse({ id, ...advance, reference: 'UTR-3' })).toHaveProperty('reference', 'UTR-3');
    expect(await failure(run((ctx) => addAdvance(ctx, { id, ...advance, reference: '4111 1111 1111 1111' })))).toContain('looks_like_card_number');
  });

  // RAD-278 (D-014): a delivered booking's advance is applied as its invoice posts; 70,000 + 5% = 73,500 a scooter.
  /** Books and delivers one scooter per order, then drafts one invoice billing them all. */
  async function billBooked(advances: string[], o: { apart?: boolean; moreOn?: string } = {}) {
    const serials = advances.map(() => `S-${tag()}`);
    const at = await setup({ serials, orders: advances.length });
    const bookings: string[] = [];
    const billed: { deliveryLineId: string; qty: ReturnType<typeof q> }[] = [];
    for (const [n, amount] of advances.entries()) {
      const line = at.lines[n] ?? { orderId: '', orderLineId: '' };
      bookings.push((await book(line.orderLineId, serials[n] ?? '', amount)).id);
      if (o.moreOn !== undefined) {
        const id = bookings[n] ?? '';
        await run(async (ctx) => addAdvance(ctx, { id, amount: m('1000'), accountId: await systemId('bank'), businessDate: o.moreOn ?? DATE }));
      }
      const deliveryId = await deliver(at, line, at.placeId, serials[n] ?? '');
      const { lines } = await run((ctx) => getDeliveryById(ctx, { id: deliveryId }));
      billed.push({ deliveryLineId: lines[0]?.id ?? '', qty: q('1') });
    }
    const draft = async (lines: typeof billed) => (await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines }))).id;
    const ids: string[] = [];
    for (const lines of o.apart ? billed.map((l) => [l]) : [billed]) ids.push(await draft(lines));
    return { id: ids[0] ?? '', ids, bookings, draftAgain: () => draft(billed) };
  }
  const paid = async (invoiceId: string) => (await run((ctx) => paidOf(ctx, 'invoices', [invoiceId]))).get(invoiceId)?.paid ?? '0.00';
  const left = async (bookingId: string) => (await run((ctx) => getBookingById(ctx, { id: bookingId }))).advance.left;

  it.each([['20000', '20000.00', '0.00'], ['80000', '73500.00', '6500.00']])(
    'applies an advance of %s to the invoice as it posts, no more than the total (RAD-278)', async (advance, applied, rest) => {
      const { id, bookings } = await billBooked([advance]);
      await run((ctx) => postInvoiceNow(ctx, { id }));
      expect([await paid(id), await left(bookings[0] ?? '')]).toEqual([applied, rest]);
    });
  it('applies both advances where one invoice bills two booked scooters (RAD-278)', async () => {
    const { id, bookings } = await billBooked(['20000', '30000']);
    await run((ctx) => postInvoiceNow(ctx, { id }));
    expect([await paid(id), await left(bookings[0] ?? ''), await left(bookings[1] ?? '')]).toEqual(['50000.00', '0.00', '0.00']);
  });
  it('applies only what is left of a part-used advance, on an invoice of its own (RAD-278)', async () => {
    const { ids: [first = '', second = ''], bookings } = await billBooked(['20000', '30000'], { apart: true });
    await run((ctx) => postInvoiceNow(ctx, { id: first }));
    const receipt = (await su.query<{ id: string }>('select id from radcore.payments where held_for_id = $1', [bookings[1]])).rows[0]?.id ?? '';
    await run((ctx) => allocatePayment(ctx, { id: receipt, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId: first, amount: m('15000') }] }));
    await run((ctx) => postInvoiceNow(ctx, { id: second }));
    expect([await paid(first), await paid(second), await left(bookings[1] ?? '')]).toEqual(['35000.00', '15000.00', '0.00']);
  });
  it('dates an application by its receipt when the money came after the invoice’s date (RAD-278)', async () => {
    const { id, bookings } = await billBooked(['20000'], { moreOn: '2026-11-16' });
    await run((ctx) => postInvoiceNow(ctx, { id }));
    const dates = await su.query<{ on: string }>(`select a.business_date::text as on from radcore.payment_allocations a
      join radcore.payments p on p.id = a.payment_id where p.held_for_id = $1 order by 1`, [bookings[0]]);
    expect(dates.rows.map((r) => r.on)).toEqual([DATE, '2026-11-16']);
    expect(await paid(id)).toBe('21000.00');
  });

  it('refuses to cancel while the advance is applied; reversed, the next invoice takes it again (RAD-278)', async () => {
    const boss = person([FULL, PART, 'invoices:cancel']);
    const { id, bookings, draftAgain } = await billBooked(['20000']);
    await run((ctx) => postInvoiceNow(ctx, { id }));
    const cancel = () => run((ctx) => cancelInvoiceNow(ctx, { id, businessDate: DATE, reason: 'Test' }), boss);
    expect(await failure(cancel())).toBe('still_applied');
    const allocation = (await su.query<{ id: string }>('select id from radcore.payment_allocations where document_id = $1', [id])).rows[0]?.id ?? '';
    await run((ctx) => reverseAllocation(ctx, { id: allocation, businessDate: DATE, reason: 'Test' }));
    await cancel();
    expect(await left(bookings[0] ?? '')).toBe('20000.00');
    const again = { id: await draftAgain() };
    await run((ctx) => postInvoiceNow(ctx, { id: again.id }));
    expect([await paid(again.id), await left(bookings[0] ?? '')]).toEqual(['20000.00', '0.00']);
  });

  // RAD-278: what an invoice leaves of an advance is paid back from the delivered booking.
  const booked = async (id: string) => run((ctx) => getBookingById(ctx, { id }));
  const refundOf = (id: string, amount: string, as: Principal = staff) => failure(run(async (ctx) =>
    refundBookingNow(ctx, { id, amount: m(amount), accountId: await systemId('bank'), businessDate: DATE }), as));

  it('pays back what the invoice left of a delivered booking’s advance, under the same two keys (RAD-278)', async () => {
    const { id, bookings: [booking = ''] } = await billBooked(['80000']);
    await run((ctx) => postInvoiceNow(ctx, { id }));
    expect((await booked(booking)).refundable).toBe(true);
    expect(await refundOf(booking, '6500', person([PART]))).toContain('refund all');
    expect(await refundOf(booking, '500', person())).toContain('refund part');
    expect(await refundOf(booking, '500', person([PART]))).toBe('ok');
    expect(await refundOf(booking, '6000')).toBe('ok');
    const after = await booked(booking);
    expect([after.status, after.advance.left]).toEqual(['delivered', '0.00']);
  });

  it('refunds nothing from a booking that is booked, not invoiced, or whose invoice is owed again (RAD-278)', async () => {
    const { id, bookings: [booking = ''] } = await billBooked(['80000']);
    const refused = async () => [(await booked(booking)).refundable, await refundOf(booking, '100')];
    expect(await refused()).toEqual([false, 'wrong_status']); // delivered, its invoice a draft
    await run((ctx) => postInvoiceNow(ctx, { id }));
    const allocation = (await su.query<{ id: string }>('select id from radcore.payment_allocations where document_id = $1', [id])).rows[0]?.id ?? '';
    await run((ctx) => reverseAllocation(ctx, { id: allocation, businessDate: DATE, reason: 'Test' }));
    expect(await refused()).toEqual([false, 'wrong_status']); // applied by hand no more
    await run((ctx) => cancelInvoiceNow(ctx, { id, businessDate: DATE, reason: 'Test' }), person(['invoices:cancel']));
    expect(await refused()).toEqual([false, 'wrong_status']);
    const live = `S-${tag()}`;
    const at = await setup({ serials: [live] });
    const other = (await book(at.lines[0]?.orderLineId ?? '', live, '100')).id;
    expect([(await booked(other)).refundable, await refundOf(other, '100')]).toEqual([false, 'wrong_status']);
  });
});
