// RAD-187 (ADR-011 §6) on a real PostgreSQL: a job's bill is the quick bill with `source = 'job'` on its order and its warranty
// lines skipping the price checks; its delivery can't be cancelled (`fitted_parts`).
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addDelivery, addOrder, cancelDeliveryNow, confirmOrderNow, jobBill } from '@radcore/lib-sales';
import { addAdjustment, addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'deliveries:cancel', 'invoices:write', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'stock:count', 'gst:write', 'company:write', 'cost:read', 'receivables:read'];
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const r = (s: string) => unitPriceString().parse(s);

describe.skipIf(!url || !superUrl)('a service job’s bill', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  beforeAll(() => owners(su, staff));
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);

  it('marks its order a job’s, lets a warranty part through at 0, and keeps its delivery', async () => {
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
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Bay ${tag()}`, kind: 'service_bay', partyId: null });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: partId, locationId: placeId,
        qty: q('2'), rate: r('500'), batches: [{ batchNo: 'B1', qty: q('2') }] }] });
      return { partyId, partId, serviceId, placeId };
    });
    await su.query("with p as (select set_config('app.principal', 'system:test', true)) update radcore.items set stocked = false from p where id = $1", [made.serviceId]);
    await priceListFrom(su, DATE, { [made.partId]: '900', [made.serviceId]: '300' }, { partyId: made.partyId });
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made.partId]);
    const line = (itemId: string, rate: string, batches: { batchId: string; qty: ReturnType<typeof q> }[] = []) => ({ itemId, qty: q('1'), rate: r(rate),
      discountPercent: percentString({ max: '100' }).parse('0'), batches, serials: [] });
    const input = (rate: string) => ({ partyId: made.partyId, businessDate: DATE, locationId: made.placeId, notes: null,
      lines: [line(made.serviceId, '300'), line(made.partId, rate, [{ batchId: batch?.id ?? '', qty: q('1') }])],
      payments: [{ method: 'cash' as const, amount: moneyString().parse('315') }] });
    // The same lines as an ordinary quick bill need an approval: a ₹0 part is under its cost and 100% off its list.
    await expect(run((ctx) => jobBill(ctx, input('0'), { warranty: [false, false] }))).rejects.toMatchObject({ code: 'needs_override' });
    const bill = await run((ctx) => jobBill(ctx, input('0'), { warranty: [false, true] }));
    expect(bill.total).toBe('315.00');
    expect(bill.left).toBe('0.00');
    const { rows: [order] } = await su.query<{ source: string | null; marks: boolean[] }>(
      'select o.source, array_agg(l.warranty order by l.line_no) as marks from radcore.sales_orders o join radcore.sales_order_lines l on l.order_id = o.id where o.id = $1 group by o.id',
      [bill.order.id]);
    expect(order).toEqual({ source: 'job', marks: [false, true] });
    await expect(run((ctx) => cancelDeliveryNow(ctx, { id: bill.delivery.id, businessDate: DATE, reason: 'Test' }))).rejects.toMatchObject({ code: 'fitted_parts' });
    // The bay is the job's own: an ordinary order can't deliver from it, nor can a count or an adjustment reach it.
    const plain = await run(async (ctx) => {
      const { id: orderId } = await addOrder(ctx, { partyId: made.partyId, businessDate: DATE, notes: null,
        lines: [{ itemId: made.partId, qty: q('1'), rate: r('900'), discountPercent: percentString({ max: '100' }).parse('0') }] });
      await confirmOrderNow(ctx, { id: orderId });
      return orderId;
    });
    await expect(run((ctx) => addDelivery(ctx, { orderId: plain, locationId: made.placeId, businessDate: DATE, notes: null, lines: [] })))
      .rejects.toMatchObject({ code: 'use_job' });
    await expect(run((ctx) => addAdjustment(ctx, { locationId: made.placeId, businessDate: DATE, reason: 'Test', lines: [] })))
      .rejects.toMatchObject({ code: 'use_job' });
  });
});
