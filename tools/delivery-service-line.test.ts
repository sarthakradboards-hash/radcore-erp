// RAD-184 (ADR-011 §6) on a real PostgreSQL: a delivery's service line (a non-stocked item) moves no stock, and a stocked part
// after it still gets its own movement's value, since each line finds its movement by the line, never by position.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addDelivery, addDeliveryReturn, addOrder, confirmOrderNow, getDeliveryById, getOrderById, postDeliveryNow } from '@radcore/lib-sales';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'parties:write', 'parties:manage', 'items:write', 'locations:write',
  'gst:write', 'company:write', 'cost:read', 'receivables:read'];
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const r = (s: string) => unitPriceString().parse(s);

describe.skipIf(!url || !superUrl)('a delivery with a service line', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);

  it('posts each stocked line at its own value and the service line at none, whatever its place in the delivery', async () => {
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: '12 MG Road', addressLine2: null, city: 'Pune', pincode: '411001' });
      await setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: moneyString().parse('100000000'), reason: 'Test' });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8716${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Notification 1/2017-CT(R)', note: null, reason: 'Test' });
      const item = (sku: string, name: string) => addItem(ctx, { sku: `${sku}-${tag()}`, name, categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: r('1') });
      const { id: partId } = await item('P', 'Motor');
      const { id: serviceId } = await item('S', 'Service charge');
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: partId, locationId: placeId,
        qty: q('2'), rate: r('500'), batches: [{ batchNo: 'B1', qty: q('2') }] }] });
      return { partyId, partId, serviceId, placeId };
    });
    await su.query("with p as (select set_config('app.principal', 'system:test', true)) update radcore.items set stocked = false from p where id = $1", [made.serviceId]);
    await priceListFrom(su, DATE, { [made.partId]: '900', [made.serviceId]: '300' }, { partyId: made.partyId });
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made.partId]);
    const lines = await run(async (ctx) => {
      const line = (itemId: string, rate: string) => ({ itemId, qty: q('1'), rate: r(rate), discountPercent: percentString({ max: '100' }).parse('0') });
      // The service line comes first: the part's movement is the delivery's only one, so a read by position would give the part nothing.
      const { id: orderId } = await addOrder(ctx, { partyId: made.partyId, businessDate: DATE, notes: null,
        lines: [line(made.serviceId, '300'), line(made.partId, '900')] });
      await confirmOrderNow(ctx, { id: orderId });
      const [service, part] = (await getOrderById(ctx, { id: orderId })).lines;
      const { id } = await addDelivery(ctx, { orderId, locationId: made.placeId, businessDate: DATE, notes: null,
        lines: [{ orderLineId: service?.id ?? '', qty: q('1'), batches: [], serials: [] },
          { orderLineId: part?.id ?? '', qty: q('1'), batches: [{ batchId: batch?.id ?? '', qty: q('1') }], serials: [] }] });
      await postDeliveryNow(ctx, { id });
      const posted = await getDeliveryById(ctx, { id });
      // A service line moves no stock, so a return naming it is refused when drafted, not only when posted.
      const serviceLine = posted.lines.find((l) => l.itemId === made.serviceId);
      await expect(addDeliveryReturn(ctx, { deliveryId: id, locationId: made.placeId, businessDate: DATE, reason: 'Came back', notes: null,
        lines: [{ deliveryLineId: serviceLine?.id ?? '', qty: q('1'), batches: [], serials: [] }] })).rejects.toMatchObject({ code: 'invalid_input' });
      return posted.lines;
    });
    // The return form offers no service charge, by this flag (RAD-278).
    expect(lines.map((l) => l.stocked)).toEqual([false, true]);
    expect(lines.map((l) => [l.itemId, l.value])).toEqual([[made.serviceId, '0.00'], [made.partId, '500.00']]);
    const { rows } = await su.query<{ n: string }>('select count(*)::text as n from radcore.stock_movements where item_id = $1', [made.serviceId]);
    expect(rows[0]?.n).toBe('0');
  });
});
