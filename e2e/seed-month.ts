// The month's sales for the accounts journey (RAD-171). Selling is flows 1 and 2, so flow 9 starts from invoices already
// posted: one to a registered buyer and one to an unregistered one, made by the real sales services as the app's own login,
// dated in the journey's month. Goods are received through the real stock engine (e2e/seed-stock.ts).
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { addParty, setCreditTerms } from '@radcore/lib-accounts';
import { gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addDelivery, addInvoice, addOrder, confirmOrderNow, getDeliveryById, getOrderById, postDeliveryNow, postInvoiceNow } from '@radcore/lib-sales';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { priceListFrom } from '../tools/price-list-fixture.ts';
import { receiveStock } from './seed-stock.ts';

const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'cost:read', 'gst:write', 'pii:read', 'parties:contact', 'suppliers:contact'];

export type MonthSale = { number: string; total: string; partyId: string; buyer: string; gstin: string | null };

/** Posts one invoice of `taxable` rupees at 18% to each buyer on `date` (a day in an open year), in Maharashtra (state
 * 27, as the company is), so each carries CGST and SGST. The first buyer is registered, the second is not. */
export async function seedMonthSales(date: string, taxable: readonly [string, string], tag: string): Promise<[MonthSale, MonthSale]> {
  const pool = new pg.Pool({ connectionString: APP_URL, max: 3 });
  const su = new pg.Pool({ connectionString: SEED_URL, max: 1 });
  const db = createDatabase(pool);
  const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope: [] };
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, { readOnly: false, isolation: 'read committed' }, as, randomUUID(), fn);
  const q = (s: string) => quantityString().parse(s);
  try {
    const hsn = `8507${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
    const stock = await run(async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: `Month goods ${tag}` });
      await putGstRate(ctx, { hsn, effectiveFrom: date, rate: percentString().parse('18'), source: 'E2E', note: null, reason: 'E2E: the month’s rate' });
      const { id: itemId } = await addItem(ctx, { sku: `MONTH-${tag}`, name: `Month battery ${tag}`, categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('1000') });
      const { id: placeId } = await addPlace(ctx, { code: `MON-${tag}`, name: `Month store ${tag}`, kind: 'store' });
      return { itemId, placeId };
    });
    const batches = await receiveStock([{ itemId: stock.itemId, qty: '10', rate: '1000' }], stock.placeId, date);
    const sell = async (buyer: string, gstin: string | null, rate: string): Promise<MonthSale> => {
      const partyId = await run(async (ctx) => {
        const { id } = await addParty(ctx, { name: buyer, kinds: ['customer'], gstin, pan: gstin === null ? null : gstin.slice(2, 12),
          composition: false, stateCode: '27', phone: null, email: null, addressLine1: '12 MG Road', addressLine2: null, city: 'Pune', pincode: '411001' });
        await setCreditTerms(ctx, { id, creditDays: 30, creditLimit: moneyString().parse('100000000'), reason: 'E2E' });
        return id;
      });
      await priceListFrom(su, date, { [stock.itemId]: rate }, { partyId });
      const order = await run(async (ctx) => {
        const { id } = await addOrder(ctx, { partyId, businessDate: date, notes: null, lines: [
          { itemId: stock.itemId, qty: q('1'), rate: unitPriceString().parse(rate), discountPercent: percentString({ max: '100' }).parse('0') }] });
        await confirmOrderNow(ctx, { id });
        return getOrderById(ctx, { id });
      });
      const delivery = await run(async (ctx) => {
        const { id } = await addDelivery(ctx, { orderId: order.id, locationId: stock.placeId, businessDate: date, notes: null, lines: [
          { orderLineId: order.lines[0]!.id, qty: q('1'), batches: [{ batchId: batches[stock.itemId]!, qty: q('1') }], serials: [] }] });
        await postDeliveryNow(ctx, { id });
        return getDeliveryById(ctx, { id });
      });
      const invoice = await run(async (ctx) => {
        const { id } = await addInvoice(ctx, { partyId, businessDate: date, notes: null,
          lines: delivery.lines.map((l) => ({ deliveryLineId: l.id, qty: q(l.qty) })) });
        return postInvoiceNow(ctx, { id });
        // Dated in the past, which a person who isn't the Owner can't post (D-089).
      }, { kind: 'system', name: 'e2e', permissions: KEYS });
      return { number: invoice.number, total: invoice.total, partyId, buyer, gstin };
    };
    // Digits differ on every call: two specs seed a month, and a GSTIN is held by one party.
    const first14 = `27AAACM${randomInt(1000, 10000)}F1Z`;
    return [await sell(`Month Motors ${tag}`, first14 + gstinCheckChar(first14), taxable[0]), await sell(`Month Walk-in ${tag}`, null, taxable[1])];
  } finally {
    await pool.end();
    await su.end();
  }
}
