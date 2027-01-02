// What the approval tests (RAD-135, RAD-234) share: a party with a limit, its item and store, and the order and delivery
// that run into the limit.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addDelivery, addOrder, confirmOrderNow, getOrderById, postDeliveryNow, postInvoiceNow } from '@radcore/lib-sales';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

export const url = process.env['TEST_DATABASE_URL'];
export const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
export const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'cost:read', 'gst:write', 'payments:write'];
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
export const q = (s: string) => quantityString().parse(s);
export const m = (s: string) => moneyString().parse(s);
// Two at 50.00 and 5% are 105.00: over a limit of 100.00.
export const LOW = '100';
export const HIGH = '10000000';

/** Called inside a describe, which it closes the pools of; `mail` starts its people's addresses. */
export function approvalWorld(mail: string) {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const failure = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  // A person, made now in a transaction of its own, as the approval engine reads their account's age (RAD-38).
  const newUser = async (permissions: string[], role = 'accounts'): Promise<Principal> => {
    const { rows } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Test person', $2 from p returning id`,
    [`${mail}-${randomUUID()}@example.test`, role]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions, role };
  };

  /** A customer with a limit of `limit`, an item rated 5% and priced 50.00 on its list, a store with 300 in batch B1, and
   * the maker and approver, made first so the approver is never newer than a request. */
  async function setup(limit: string) {
    // The Owner, who alone posts an invoice dated in the past (D-089).
    const maker = await newUser(KEYS, 'owner');
    const approver = await newUser(['sales:override']);
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: '1 Main Road', addressLine2: null, city: 'Pune', pincode: '411001' });
      await setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: m(limit), reason: 'Test' });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8715${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `O-${tag()}`, name: 'Battery pack', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('30') });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: placeId,
        qty: q('300'), rate: unitPriceString().parse('30'), batches: [{ batchNo: 'B1', qty: q('300') }] }] });
      return { partyId, itemId, placeId };
    });
    await priceListFrom(su, DATE, { [made.itemId]: '50' }, { partyId: made.partyId });
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made.itemId]);
    return { ...made, batchId: batch?.id ?? '', maker, approver };
  }
  type At = Awaited<ReturnType<typeof setup>>;
  const limit = (at: At, value: string) => run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: 30, creditLimit: m(value), reason: 'Test' }));
  const order = (at: At, qty: string, discount = '0') => run(async (ctx) => (await addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
    lines: [{ itemId: at.itemId, qty: q(qty), rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse(discount) }] })).id, at.maker);
  const draftDelivery = (at: At, orderId: string, qty: string) => run(async (ctx) => {
    const orderLineId = (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '';
    return (await addDelivery(ctx, { orderId, locationId: at.placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId, qty: q(qty), batches: [{ batchId: at.batchId, qty: q(qty) }], serials: [] }] })).id;
  }, at.maker);
  /** A confirmed order for `qty`, its whole delivery posted, under a limit that lets it through, then back to `after`. */
  const delivered = async (at: At, qty: string, after: string) => {
    await limit(at, HIGH);
    const orderId = await order(at, qty);
    await run((ctx) => confirmOrderNow(ctx, { id: orderId }), at.maker);
    const deliveryId = await draftDelivery(at, orderId, qty);
    await run((ctx) => postDeliveryNow(ctx, { id: deliveryId }), at.maker);
    await limit(at, after);
    return { orderId, deliveryId };
  };
  // 100 more delivered and not invoiced: the party owes 5,250.00 more.
  const grow = (at: At, after = LOW) => delivered(at, '100', after);
  const postDelivery = (at: At, id: string) => failure(run((ctx) => postDeliveryNow(ctx, { id }), at.maker));
  const postInvoice = (at: At, id: string) => failure(run((ctx) => postInvoiceNow(ctx, { id }), at.maker));

  return { db, su, staff, run, failure, newUser, setup, limit, order, draftDelivery, delivered, grow, postDelivery, postInvoice };
}
