// RAD-258 (ADR-001 §7a; the architect's rule on RAD-257) on a real PostgreSQL: purchase orders, goods receipts, purchase
// bills and supplier returns are searched by number or supplier's name (bills also by the supplier's own bill number), and by
// date, over the whole list, within the reader's scope. A supplier's phone, email or GSTIN finds nothing.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear } from '@radcore/lib-accounts';
import { gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addBill, addOrder, addReceipt, addReturn, getOrderById, getReceiptById, listBillsPage, listOrdersPage, listReceiptsPage,
  listReturnsPage, placeOrder, postReceipt,
} from '@radcore/lib-purchasing';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { checker } from './second-person.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['purchasing:read', 'purchasing:write', 'inward:write', 'inward:qc', 'supplier_returns:write', 'bills:write', 'parties:write',
  'parties:manage', 'items:write', 'locations:write', 'cost:read', 'gst:write', 'stock:read'];
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const digits = (n: number) => String(randomBytes(4).readUInt32BE() % 10 ** n).padStart(n, '0');
const q = (s: string) => quantityString().parse(s);

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the purchase search tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('searching the purchase lists', { timeout: 120_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal) => runInTransaction(db, WRITE, as, randomUUID(), fn);

  // A role of the test's own with a PO limit high enough to place at once, so no built-in role another file reads changes.
  const staffWithLimit = async (): Promise<Principal> => {
    const key = `t_${letters(10).toLowerCase()}`;
    await su.query(`begin; set local app.principal = 'system:test';
      insert into radcore.roles (key, name, description, second_factor_required) values ('${key}', '${key}', 'Test', false);
      insert into radcore.purchase_order_limits (role, max_total) values ('${key}', '100000000'); commit`);
    return { kind: 'user', userId: randomUUID(), permissions: KEYS, role: key };
  };

  /** A supplier with one of each: a placed PO, its posted receipt with a reject, a draft return of it and a draft bill. */
  async function bought(staff: Principal) {
    const name = `Supplier ${letters(12)}`;
    const billNo = `SB/${letters(8)}`;
    const registered = `27QSETA0001A1Z${gstinCheckChar('27QSETA0001A1Z')}`; // made up: only a registered supplier charges GST
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: supplierId } = await addParty(ctx, { name, kinds: ['supplier'], gstin: registered, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${letters(12)}` });
      const hsn = `8507${digits(4)}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `PS-${letters(10)}`, name: 'Battery pack', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('100') });
      const stores = (await addPlace(ctx, { code: `S${letters(8)}`, name: `Stores ${letters(12)}`, kind: 'stores' })).id;
      const rejects = (await addPlace(ctx, { code: `R${letters(8)}`, name: `Rejected ${letters(12)}`, kind: 'rejected' })).id;
      const { id: orderId } = await addOrder(ctx, { supplierId, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId, qty: q('2'), rate: unitPriceString().parse('100') }] });
      await placeOrder(ctx, { id: orderId });
      const poLineId = (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '';
      return { supplierId, itemId, stores, rejects, orderId, poLineId };
    }, staff);
    const { id: receiptId } = await run((ctx) => addReceipt(ctx, { orderId: made.orderId, businessDate: DATE, locationId: made.stores,
      rejectsLocationId: made.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: made.poLineId, received: q('2') }] }), staff);
    const lineId = (await run((ctx) => getReceiptById(ctx, { id: receiptId }), staff)).lines[0]?.id ?? '';
    await run((ctx) => postReceipt(checker(ctx), { id: receiptId, lines: [{ lineId, batches: [{ batchNo: 'L1', accepted: q('1'), rejected: q('1') }],
      rejectReason: 'Dented', serials: [] }] }), staff);
    const batchId = (await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made.itemId])).rows[0]?.id ?? '';
    const { id: returnId } = await run((ctx) => addReturn(ctx, { supplierId: made.supplierId, businessDate: DATE, locationId: made.rejects,
      reason: 'Dented', notes: null, lines: [{ receiptLineId: lineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] }), staff);
    const { id: billId } = await run((ctx) => addBill(ctx, { supplierId: made.supplierId, businessDate: DATE, supplierInvoiceNumber: billNo,
      supplierInvoiceDate: DATE, supplierGstin: registered, statedTotal: moneyString().parse('105'), fileId: null, notes: null,
      lines: [{ kind: 'goods', poLineId: made.poLineId, receiptLineId: lineId, qty: q('1'), rate: unitPriceString().parse('100') }] }), staff);
    // What a search must never match, set after the documents so none of their checks see it.
    const first14 = `27${letters(3)}P${letters(1)}${digits(4)}${letters(1)}1Z`;
    const private_ = [`+919${digits(9)}`, `${letters(12).toLowerCase()}@example.test`, first14 + gstinCheckChar(first14)];
    await su.query(`begin; set local app.principal = 'system:test';
      update radcore.parties set phone = '${private_[0]}', email = '${private_[1]}', gstin = '${private_[2]}' where id = '${made.supplierId}'; commit`);
    return { ...made, receiptId, returnId, billId, name, billNo, private_ };
  }

  type Page = (ctx: Ctx, input: { filter: Record<string, unknown>; limit: number; after?: string }) =>
    Promise<{ items: { id: string; number: string | null }[]; next: string | null }>;

  it('finds each by number or supplier, by date and past the first page; never by a private field or outside the reader’s scope', async () => {
    const staff = await staffWithLimit();
    const stranger: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope: ['purchasing:read'] };
    // The older set is the target: newest first, it isn't on a first page of one.
    const target = await bought(staff);
    await bought(staff);
    const lists: [Page, string][] = [[listOrdersPage, target.orderId], [listReceiptsPage, target.receiptId], [listReturnsPage, target.returnId],
      [listBillsPage, target.billId]];
    for (const [page, id] of lists) {
      const find = async (filter: Record<string, unknown>, as = staff) => (await run((ctx) => page(ctx, { filter, limit: 1 }), as)).items;
      const ids = async (filter: Record<string, unknown>, as = staff) => (await find(filter, as)).map((r) => r.id);
      expect(await ids({})).not.toEqual([id]);
      const found = await find({ search: target.name.toLowerCase() });
      expect(found.map((r) => r.id)).toEqual([id]);
      const number = found[0]?.number;
      // A draft has no number: only its party finds it.
      expect(await ids({ search: number ?? target.name })).toEqual([id]);
      expect(await ids({ search: target.name, dates: { from: DATE, to: DATE } })).toEqual([id]);
      expect(await ids({ search: target.name, dates: { to: '2026-11-01' } })).toEqual([]);
      for (const text of target.private_) expect(await ids({ search: text })).toEqual([]);
      expect(await ids({ search: target.name }, stranger)).toEqual([]);
    }
    const byBillNo = async (as: Principal) => (await run((ctx) => listBillsPage(ctx, { filter: { search: target.billNo.toLowerCase() }, limit: 1 }), as)).items;
    expect((await byBillNo(staff)).map((r) => r.id)).toEqual([target.billId]);
    expect(await byBillNo(stranger)).toEqual([]);

    // A receipt's page asks for the bills on its own lines.
    expect((await run((ctx) => listBillsPage(ctx, { filter: { receiptId: target.receiptId }, limit: 5 }), staff)).items.map((r) => r.id)).toEqual([target.billId]);

    // A search is paged through: several orders of one date, each coming back once.
    const orders = [target.orderId];
    for (let n = 0; n < 2; n += 1) {
      orders.push((await run((ctx) => addOrder(ctx, { supplierId: target.supplierId, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId: target.itemId, qty: q('1'), rate: unitPriceString().parse('100') }] }), staff)).id);
    }
    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await run((ctx) => listOrdersPage(ctx, { filter: { search: target.name }, limit: 1, ...(after === undefined ? {} : { after }) }), staff);
      seen.push(...page.items.map((r) => r.id));
      after = page.next ?? undefined;
    } while (after !== undefined && seen.length <= orders.length);
    expect([...seen].sort()).toEqual([...orders].sort());
  });
});
