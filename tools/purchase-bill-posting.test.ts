// RAD-138 PR 3 (M4-03; ADR-008 §7, §7a, §12, §15; ADR-006 §4, §6, F2, F3; RC-023, RC-056, RC-172) on a real PostgreSQL,
// as the runtime login: posting purchase bills. Each test makes its own supplier (registered, so its input GST is
// claimed), item at 5%, places, opening stock, placed PO and posted goods receipt, then bills it. Goods Received Not
// Billed is cleared by exactly what was accrued, accepted goods first; the price difference goes to stock across the
// sellable places holding the item, and to cost of goods sold for what's gone; a line past the tolerance waits for
// someone else's approval under bills:approve, which posts it.
import { randomBytes, randomUUID } from 'node:crypto';
import { addExpenseCategory, addParty, allocatePayment, JOURNAL_SERIES, journalEntryById, journalPage, openFinancialYear, recordPayment, reverseAllocation, toPayParty } from '@radcore/lib-accounts';
import { gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate, putRcmRule, unpaidCreditOf } from '@radcore/lib-gst';
import { AppError, decideApproval, loadConfig, purchaseBillFileService, Settings, supplierCreditFileService, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addBill, addOrder, addReceipt, addReturn, BILL_SERIES, grniByReceiptLine, billApproval, cancelBillNow, cancelReceiptNow, getBillById, getOrderById, getReceiptById, placeOrder, postBillNow,
  listBillsPage, postReceipt, postReturn,
  purchaseRegister,
} from '@radcore/lib-purchasing';
import { addCategory, addItem, addPlace, requalifyTransfer } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { rawOf } from '../packages/db/src/tx.ts';
import { turnsHeldBy } from './books-turn.ts';
import { createApp, listen } from '../apps/api/src/app.ts';
import purchasingRoutes from '../apps/api/src/routes/purchasing.ts';
import { listAuditTrailPage } from '../packages/lib-platform/src/audit-trail.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { checker } from './second-person.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['purchasing:read', 'purchasing:write', 'inward:write', 'inward:qc', 'bills:write', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'cost:read', 'gst:write', 'journal:read', 'stock:read',
  'supplier_returns:write', 'payments:read', 'payments:write', 'accounts:write', 'reports:read'];
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const gstin = () => {
  const first14 = `27${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return `${first14}${gstinCheckChar(first14)}`;
};

describe.skipIf(!url || !superUrl)('posting purchase bills', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal, settings?: Settings) =>
    runInTransaction(db, WRITE, as, randomUUID(), (ctx) => fn(settings === undefined ? ctx : { ...ctx, settings }));
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code
    : (e as { cause?: { constraint?: string } }).cause?.constraint ?? String(e)));

  // A person made now, as the approval engine reads their account's age (RAD-38), with a role of the test's own whose PO
  // limit places at once.
  const person = async (permissions: string[], own: string[] = []): Promise<Principal> => {
    const key = `t_${letters(10).toLowerCase()}`;
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [key]);
      await c.query("insert into radcore.purchase_order_limits (role, max_total) values ($1, '100000000')", [key]);
      const { rows } = await c.query<{ id: string }>(`insert into radcore.users (email, display_name, role) values ($1, 'Test person', $2) returning id`,
        [`bills-${randomUUID()}@example.test`, key]);
      await c.query('commit');
      return { kind: 'user', userId: rows[0]?.id ?? '', permissions, ownScope: own, role: key };
    } finally {
      c.release();
    }
  };
  const file = async () => {
    const id = randomUUID();
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
        values ($1, 'purchase_bill', $2, 'bill.pdf', 'application/pdf', 2048, 'ready')`, [id, `purchase_bill/${id}`]);
      await c.query('commit');
    } finally {
      c.release();
    }
    return id;
  };

  type Setup = { stock?: Record<string, string>; ordered: string; received: { accepted: string; rejected: string };
    supplier?: 'composition' | 'unregistered'; serials?: string[] };
  /** F2's start, by default: SCOOTER at Stores 2 at 60,000.00 each, a PO for 3 at 62,000.00, and a receipt of 3 into Stores
   * of which QC accepts 2 and rejects 1 into Rejected. `stock` puts other opening stock at the named places instead. */
  async function setup(o: Setup = { ordered: '3', received: { accepted: '2', rejected: '1' } }, as?: Principal) {
    const staff = as ?? await person(KEYS);
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const supplierGstin = o.supplier === 'unregistered' ? null : gstin();
      const { id: supplierId } = await addParty(ctx, { name: `Supplier ${tag()}`, kinds: ['supplier'], gstin: supplierGstin, pan: null,
        composition: o.supplier === 'composition',
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      // From FY 2025-26 too, for an invoice of last year (time_barred).
      await putGstRate(ctx, { hsn: '9965', effectiveFrom: '2025-04-01', rate: percentString().parse('18'), source: 'Test', note: null, reason: 'Test' })
        .catch(() => undefined);
      await putGstRate(ctx, { hsn: '9965', effectiveFrom: '2026-04-01', rate: percentString().parse('18'), source: 'Test', note: null, reason: 'Test' })
        .catch(() => undefined);
      const { id: itemId } = await addItem(ctx, { sku: `F-${tag()}`, name: 'Scooter', categoryId, hsn, unit: 'NOS', barcode: null, serialised: o.serials !== undefined,
        hasChassis: false, purchasePrice: unitPriceString().parse('62000') });
      const place = async (kind: string) => (await addPlace(ctx, { code: `${kind.slice(0, 2).toUpperCase()}${tag()}`, name: `${kind} ${tag()}`,
        kind: kind as 'stores' })).id;
      const places = { stores: await place('stores'), store: await place('store'), rejected: await place('rejected') };
      const stock = o.stock ?? { stores: '2' };
      const ins = Object.entries(stock).filter(([, n]) => n !== '0').map(([k, n]) => ({ itemId, locationId: places[k as 'stores'], qty: q(n),
        rate: unitPriceString().parse('60000'), batches: [{ batchNo: 'OPEN', qty: q(n) }] }));
      if (ins.length > 0) await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins });
      return { supplierId, supplierGstin, itemId, places };
    }, staff);
    // The order and receipt in a transaction of their own, so the opening stock's journal turn isn't held while the PO
    // draws its number: other files' setups take the PO's turn, then the journal's.
    const { supplierId, itemId, places } = made;
    const bought = await run(async (ctx) => {
      const { id: orderId } = await addOrder(ctx, { supplierId, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId, qty: q(o.ordered), rate: unitPriceString().parse('62000') }] });
      await placeOrder(ctx, { id: orderId });
      const poLineId = (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '';
      const received = dec2(o.received.accepted, o.received.rejected);
      const { id: receiptId } = await addReceipt(ctx, { orderId, businessDate: DATE, locationId: places.stores, rejectsLocationId: places.rejected,
        supplierRef: null, notes: null, lines: [{ orderLineId: poLineId, received: q(received) }] });
      const receiptLineId = (await getReceiptById(ctx, { id: receiptId })).lines[0]?.id ?? '';
      await postReceipt(checker(ctx), { id: receiptId, lines: [{ lineId: receiptLineId, batches: [{ batchNo: o.serials === undefined ? null : 'L1', accepted: q(o.received.accepted),
        rejected: q(o.received.rejected) }],
        serials: (o.serials ?? []).map((serialNo, n) => ({ serialNo, chassisNo: null, batchNo: 'L1', rejected: n >= Number(o.received.accepted) })), rejectReason: o.received.rejected === '0' ? null : 'Dented panel' }] });
      return { orderId, poLineId, receiptId, receiptLineId };
    }, staff);
    return { ...made, ...bought, staff };
  }
  const dec2 = (a: string, b: string) => String(Number(a) + Number(b));
  type At = Awaited<ReturnType<typeof setup>>;
  // The supplier's own, made by setup's one receipt: the item also holds opening stock in a batch with no supplier.
  const receivedBatch = async (at: At) => (await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1 and supplier_id = $2',
    [at.itemId, at.supplierId])).rows[0]?.id ?? '';
  const goods = (at: At, qty: string, rate: string, receiptLineId: string | null = at.receiptLineId) => ({ kind: 'goods' as const, poLineId: at.poLineId,
    receiptLineId, qty: q(qty), rate: unitPriceString().parse(rate) });
  const freight = (amount: string) => ({ kind: 'charge' as const, charge: 'freight' as const, description: 'Freight', hsn: '9965',
    amount: moneyString().parse(amount) });
  const draft = async (at: At, o: { lines: (ReturnType<typeof goods> | (ReturnType<typeof freight> & { expenseCategoryId?: string; expenseAccountId?: string; tdsSectionId?: string }))[]; total: string; file?: boolean; number?: string; invoiceDate?: string; texts?: { afterLine: number; kind: 'section' | 'note'; text: string }[] },
    as: Principal = at.staff) => {
    const fileId = o.file === false ? null : await file();
    return run((ctx) => addBill(ctx, { supplierId: at.supplierId, businessDate: DATE, supplierInvoiceNumber: o.number ?? `INV/${tag()}`,
      supplierInvoiceDate: o.invoiceDate ?? DATE, supplierGstin: at.supplierGstin, statedTotal: moneyString().parse(o.total), fileId, notes: null,
      lines: o.lines, ...(o.texts === undefined ? {} : { texts: o.texts }) }), as);
  };
  const post = (at: At, id: string, as: Principal = at.staff, settings?: Settings) => run((ctx) => postBillNow(ctx, { id }), as, settings);
  const position = async (itemId: string, locationId: string) => (await pool.query<{ qty: string; value: string }>(`select
    coalesce(sum(case direction when 'in' then qty when 'out' then -qty else 0 end), 0)::numeric(18, 0)::text as qty,
    coalesce(sum(case direction when 'out' then -value else value end), 0)::numeric(18, 2)::text as value
    from radcore.stock_movements where item_id = $1 and location_id = $2`, [itemId, locationId])).rows[0];
  const entryOf = (at: At, billId: string) => run(async (ctx) => {
    const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: DATE, kind: 'purchase_bill' } });
    const id = page.items.find((e) => e.source.id === billId && e.reversesEntryId === null)?.id ?? '';
    return (await journalEntryById(ctx, { id })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).sort();
  }, at.staff);
  const grni = async (at: At, more: string[] = []) => (await pool.query<{ v: string }>(`select coalesce(sum(l.credit - l.debit), 0)::numeric(18, 2)::text as v
    from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id join radcore.journal_entries e on e.id = l.entry_id
    where a.system_key = 'grni' and e.source_id = any($1::uuid[])`, [[at.receiptId, ...more, ...(await billIds(at))]])).rows[0]?.v;
  const billIds = async (at: At) => (await pool.query<{ id: string }>('select id from radcore.purchase_bills where party_id = $1', [at.supplierId]))
    .rows.map((r) => r.id);

  // F3: the 2 accepted billed at 62,500.00 against 62,000.00 accrued; Stores holds 4, at least the 2, so all 1,000.00
  // goes to stock there. Goods Received Not Billed is left with the reject's 62,000.00 (F4's start).
  it('posts F3: Dr GRNB 124,000.00, Stock 1,000.00, Input GST 3,125.00 each, Cr Creditors 131,250.00, numbered PB', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' });
    const posted = await post(at, id);
    expect([posted.status, posted.number]).toEqual(['posted', expect.stringMatching(/^PB\/\d{2}-\d{2}\/\d{5}$/) as unknown]);
    expect(await entryOf(at, id)).toEqual([`Creditors 0.00 131250.00`, `Goods Received Not Billed 124000.00 0.00`, `Input CGST 3125.00 0.00`,
      `Input SGST 3125.00 0.00`, `Stock in Hand 1000.00 0.00`].sort());
    expect(await position(at.itemId, at.places.stores)).toEqual({ qty: '4', value: '245000.00' });
    expect(await grni(at)).toBe('62000.00');
    const b = await run((ctx) => getBillById(ctx, { id }), at.staff);
    expect([b.status, b.total, b.amounts.cgst]).toEqual(['posted', '131250.00', '3125.00']);
  });

  // RAD-277: the trail is filtered by a bill's number, its lines too, only for who may read bills.
  it('finds a posted bill and its lines in the audit trail by number, and names them only with purchasing:read', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' });
    const number = (await post(at, id)).number ?? '';
    // The day the rows were written, from the database: a test never reads the run date (RC-156).
    const day = (await su.query<{ day: string }>(`select (occurred_at at time zone 'Asia/Kolkata')::date::text as day
      from radcore.audit_log where record_id = $1 limit 1`, [id])).rows[0]!.day;
    const trail = async (permissions: string[]) => (await run((ctx) => listAuditTrailPage(ctx, { filter: { occurred: { from: day, to: day }, number }, limit: 50 }),
      { ...at.staff, permissions } as Principal)).items;
    const rows = await trail(['audit:read', 'purchasing:read']);
    expect(new Set(rows.map((r) => r.tableName))).toContain('purchase_bill_lines');
    expect(rows.every((r) => r.recordId === id || r.ownerId === id)).toBe(true);
    expect(rows.find((r) => r.recordId === id)?.refs[id]).toEqual({ table: 'purchase_bills', label: number });
    expect(await trail(['audit:read'])).toEqual([]);
  });

  const inward = async (billId: string) => (await pool.query<Record<string, unknown>>(
    'select * from radcore.gst_inward_lines where document_id = $1 order by line_id, sign', [billId])).rows;

  // RAD-268 (ADR-010 §6): 3B reads what the bill stored, so the supplier's later kind and state change nothing, both ways.
  it('leaves a posted bill’s 3B rows as they were when its supplier turns composition or regular, or moves state', async () => {
    for (const supplier of [undefined, 'composition'] as const) {
      const at = await setup({ ordered: '2', received: { accepted: '2', rejected: '0' }, ...(supplier === undefined ? {} : { supplier }) });
      const { id } = await draft(at, { lines: [goods(at, '2', '62000')], total: supplier === undefined ? '130200' : '124000' });
      expect((await post(at, id)).status).toBe('posted');
      const before = await inward(id);
      expect(before.map((r) => [r['registered'], r['intra_state'], r['credit_reason']]))
        .toEqual([[true, true, supplier === undefined ? null : 'supplier_kind']]);
      await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.parties set composition = not composition,
        state_code = '29', gstin = '29' || substr(gstin, 3) from p where id = $1`, [at.supplierId]);
      expect(await inward(id)).toEqual(before);
    }
  });

  // RAD-228: sections and notes on a bill change nothing the bill counts, posts or waits for.
  it('posts the same entry, input GST and GRNB, and waits for the same approval, with sections and notes on the bill as without (RAD-228)', async () => {
    const [a, b] = [await setup(), await setup()];
    const approver = await person(['purchasing:read', 'bills:approve', 'cost:read']);
    const texts = [{ afterLine: 0, kind: 'section' as const, text: 'Goods <b>&</b>' }, { afterLine: 1, kind: 'note' as const, text: 'Supplier’s remark' }];
    const sameFor = async (at: At, withTexts: boolean) => {
      const t = withTexts ? { texts } : {};
      const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250', ...t });
      const posted = await post(at, id);
      const credit = (await pool.query(`select credit_cgst, credit_sgst, credit_igst, credit_reason from radcore.purchase_bill_lines where bill_id = $1`, [id])).rows;
      const bill = await run((ctx) => getBillById(ctx, { id }), at.staff);
      const left = (await run((ctx) => getOrderById(ctx, { id: at.orderId }), at.staff)).lines[0]?.toBill;
      // The over-rate bill (2.01% over the PO's rate) waits for bills:approve, and an approval posts it.
      const { id: over } = await draft(at, { lines: [goods(at, '1', '63246.20')], total: '66409', ...t });
      const asked = await post(at, over);
      await run((ctx) => decideApproval(ctx, billApproval, asked.approvalId ?? '', { decision: 'approve', versionHash: asked.versionHash ?? '' }), approver);
      return { status: posted.status, entry: await entryOf(at, id), credit, amounts: [bill.total, bill.amounts.taxable, bill.amounts.cgst, bill.amounts.sgst],
        grni: await grni(at), left, over: [asked.status, (await run((ctx) => getBillById(ctx, { id: over }), at.staff)).status] };
    };
    const [x, y] = [await sameFor(a, true), await sameFor(b, false)];
    expect(x).toEqual(y);
    expect(x.over).toEqual(['pending_approval', 'posted']);
    expect(x.amounts).toEqual(['131250.00', '125000.00', '3125.00', '3125.00']);
  });

  it('posts F3’s variants: 1 held of the 2 billed splits 500.00 to stock and 500.00 to COGS; Stores 1 and Store 3 take 250.00 and 750.00', async () => {
    const one = await setup({ stock: {}, ordered: '3', received: { accepted: '2', rejected: '1' } });
    // The 2 accepted came into Stores; one has gone since, so 1 is held of the 2 billed.
    const batchId = await receivedBatch(one);
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, outs: [{ itemId: one.itemId,
      locationId: one.places.stores, qty: q('1'), batches: [{ batchId, qty: q('1') }] }] }), one.staff);
    const { id } = await draft(one, { lines: [goods(one, '2', '62500')], total: '131250' });
    await post(one, id);
    expect((await entryOf(one, id)).filter((l) => l.startsWith('Stock in Hand') || l.startsWith('Cost of Goods Sold')))
      .toEqual(['Cost of Goods Sold 500.00 0.00', 'Stock in Hand 500.00 0.00']);
    const spread = await setup({ stock: { store: '3' }, ordered: '3', received: { accepted: '2', rejected: '1' } });
    const { id: b2 } = await draft(spread, { lines: [goods(spread, '2', '62500')], total: '131250' });
    await post(spread, b2);
    // Stores holds the 2 accepted (in at 124,000.00) and Store 3 (at 180,000.00): 4,000 split 2:3 of 5 is 400.00 and 600.00.
    expect([(await position(spread.itemId, spread.places.stores))?.value, (await position(spread.itemId, spread.places.store))?.value])
      .toEqual(['124400.00', '180600.00']);
  });

  // D-108: the posted bill as a register row, and its return's debit note as a minus row, under the range's totals.
  it('lists a bill and its return’s debit note in the purchase register', async () => {
    const at = await setup({ stock: {}, ordered: '2', received: { accepted: '1', rejected: '1' } });
    const number = `REG/${tag()}`;
    const { id } = await draft(at, { lines: [goods(at, '2', '62000')], total: '130200', number });
    await post(at, id);
    const batchId = await receivedBatch(at);
    const { id: back } = await run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.places.rejected,
      reason: 'Dented', notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] }), at.staff);
    await run((ctx) => postReturn(ctx, { id: back }), at.staff);
    const r = await run((ctx) => purchaseRegister(ctx, { from: DATE, to: DATE }), at.staff);
    const mine = r.rows.filter((x) => x.id === id || x.id === back).sort((a, b) => a.kind.localeCompare(b.kind));
    expect(mine.map((x) => [x.kind, x.supplierGstin, x.taxable, x.total])).toEqual([['bill', at.supplierGstin, '124000.00', '130200.00'],
      ['debit_note', at.supplierGstin, '-62000.00', '-65100.00']]);
    expect([mine[0]?.supplierNumber, mine[0]?.supplierDate]).toEqual([number, DATE]);
    const paise = (v: unknown) => BigInt(String(v).replace('.', ''));
    expect(paise(r.totals.total)).toBe(r.rows.reduce((t, x) => t + paise(x.total), 0n));
  });

  // A cancelled bill stays in its month, reversed in the month it was cancelled: the two add to nothing.
  it('keeps a cancelled bill in its month of the purchase register, and reverses it in the month of the cancellation', async () => {
    const at = await setup({ stock: {}, ordered: '2', received: { accepted: '2', rejected: '0' } });
    const { id } = await draft(at, { lines: [goods(at, '2', '62000')], total: '130200' });
    await post(at, id);
    await run((ctx) => cancelBillNow(ctx, { id, businessDate: '2026-12-10', reason: 'Test' }), at.staff);
    const month = async (from: string, to: string) => (await run((ctx) => purchaseRegister(ctx, { from, to }), at.staff)).rows
      .filter((x) => x.id === id).map((x) => [x.date, x.reversed, x.total]);
    expect(await month('2026-11-01', '2026-11-30')).toEqual([[DATE, false, '130200.00']]);
    expect(await month('2026-12-01', '2026-12-31')).toEqual([['2026-12-10', true, '-130200.00']]);
  });

  // Everyone's bills: the purchase key, even for one's own, doesn't open the register.
  it('refuses the purchase register without reports:read', async () => {
    const own = await person(['purchasing:read'], ['purchasing:read']);
    expect(await code(run((ctx) => purchaseRegister(ctx, { from: DATE, to: DATE }), own))).toBe('forbidden');
  });

  // D-105 (ADR-006 §4): a serialised line's difference lands on the units of its own receipt, not on the item by quantity.
  it('puts a bill’s price difference on its receipt’s own units, and takes it back on cancel', async () => {
    const serials = [1, 2, 3].map((n) => `SB-${n}-${tag()}`);
    const at = await setup({ stock: {}, ordered: '3', received: { accepted: '2', rejected: '1' }, serials });
    const costs = async () => (await pool.query<{ cost: string }>('select cost::text from radcore.units where item_id = $1', [at.itemId])).rows.map((r) => r.cost);
    const { id } = await draft(at, { lines: [goods(at, '3', '63000')], total: '198450' });
    await post(at, id);
    expect(await costs()).toEqual(['63000.00', '63000.00', '63000.00']);
    await run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Test' }), at.staff);
    expect(await costs()).toEqual(['62000.00', '62000.00', '62000.00']);
  });

  // A bill of the accepted alone leaves the reject out, even when its serial sorts first.
  it('keeps the reject’s share off when only the accepted are billed', async () => {
    const serials = [2, 3, 1].map((n) => `SC-${n}-${tag()}`);
    const at = await setup({ stock: {}, ordered: '3', received: { accepted: '2', rejected: '1' }, serials });
    const costs = async () => (await pool.query<{ cost: string }>('select cost::text from radcore.units where item_id = $1 order by serial_no', [at.itemId]))
      .rows.map((r) => r.cost);
    const bill = async (qty: string, total: string) => post(at, (await draft(at, { lines: [goods(at, qty, '63000')], total })).id);
    await bill('2', '132300');
    expect(await costs()).toEqual(['62000.00', '63000.00', '63000.00']);
    await bill('1', '66150');
    expect(await costs()).toEqual(['63000.00', '63000.00', '63000.00']);
  });

  it('puts the share on the reject kept when the other went back before the bill', async () => {
    const serials = [1, 2, 3].map((n) => `SG-${n}-${tag()}`);
    const at = await setup({ stock: {}, ordered: '3', received: { accepted: '1', rejected: '2' }, serials });
    const batchId = await receivedBatch(at);
    const { id: back } = await run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.places.rejected,
      reason: 'Dented', notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }],
        serials: [serials[1]!] }] }), at.staff);
    await run((ctx) => postReturn(ctx, { id: back }), at.staff);
    const { id } = await draft(at, { lines: [goods(at, '2', '63000')], total: '132300' });
    await post(at, id);
    const costs = await pool.query<{ cost: string }>('select cost::text from radcore.units where item_id = $1 order by serial_no', [at.itemId]);
    expect(costs.rows.map((r) => r.cost)).toEqual(['63000.00', '62000.00', '63000.00']);
  });

  // The unit leaves at what the bill left it worth, not at what it came in at (D-105).
  it('returns a billed unit to the supplier at its cost after the bill', async () => {
    const serials = [1, 2].map((n) => `SR-${n}-${tag()}`);
    const at = await setup({ stock: {}, ordered: '2', received: { accepted: '1', rejected: '1' }, serials });
    const { id } = await draft(at, { lines: [goods(at, '2', '63000')], total: '132300' });
    await post(at, id);
    const batchId = await receivedBatch(at);
    const { id: back } = await run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.places.rejected,
      reason: 'Dented', notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }],
        serials: [serials[1]!] }] }), at.staff);
    await run((ctx) => postReturn(ctx, { id: back }), at.staff);
    expect(await position(at.itemId, at.places.rejected)).toEqual({ qty: '0', value: '0.00' });
  });

  it('leaves the reject unbilled when only the accepted are billed, and clears GRNB exactly when the reject is billed after', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62000')], total: '130200' });
    await post(at, id);
    expect(await grni(at)).toBe('62000.00');
    // The reject billed at its own rate: its difference (0 here) onto Rejected, and GRNB at exactly 0.
    const { id: rest } = await draft(at, { lines: [goods(at, '1', '62000')], total: '65100' });
    await post(at, rest);
    expect(await grni(at)).toBe('0.00');
    // Nothing is left on that receipt line: one more is over_received.
    const { id: more } = await draft(at, { lines: [goods(at, '1', '62000')], total: '65100' });
    expect(await code(post(at, more))).toBe('over_received');
  });

  it('bills a receipt line less the rejects returned before it was billed, and GRNB ends at exactly 0 (ADR-008 §7)', async () => {
    const at = await setup({ stock: {}, ordered: '4', received: { accepted: '2', rejected: '2' } });
    const batchId = await receivedBatch(at);
    const { id: back } = await run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.places.rejected,
      reason: 'Dented', notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] }),
    at.staff);
    await run((ctx) => postReturn(ctx, { id: back }), at.staff);
    // 4 came in and 1 went back: 4 is over_received, 3 posts.
    const { id: all } = await draft(at, { lines: [goods(at, '4', '62000')], total: '260400' });
    expect(await code(post(at, all))).toBe('over_received');
    const { id } = await draft(at, { lines: [goods(at, '3', '62000')], total: '195300' });
    await post(at, id);
    expect(await grni(at, [back])).toBe('0.00');
    // The books check's figures for that receipt line (RAD-95): 248,000.00 accrued, all of it cleared by the return and bill.
    expect((await run((ctx) => grniByReceiptLine(ctx), at.staff)).filter((l) => l.receiptLineId === at.receiptLineId))
      .toEqual([{ receiptLineId: at.receiptLineId, accrued: '248000.00', open: '0.00' }]);
  });

  // RAD-226: what an order offers to receive and to bill, from the same sums the checks use.
  const offered = async (at: At) => (await run((ctx) => getOrderById(ctx, { id: at.orderId }), at.staff)).lines[0]!;
  const arrive = (at: At, received: string, post: boolean) => run(async (ctx) => {
    const { id } = await addReceipt(ctx, { orderId: at.orderId, businessDate: DATE, locationId: at.places.stores, rejectsLocationId: at.places.rejected,
      supplierRef: null, notes: null, lines: [{ orderLineId: at.poLineId, received: q(received) }] });
    if (post) {
      const lineId = (await getReceiptById(ctx, { id })).lines[0]?.id ?? '';
      await postReceipt(checker(ctx), { id, lines: [{ lineId, batches: [{ batchNo: null, accepted: q(received), rejected: q('0') }], serials: [], rejectReason: null }] });
    }
    return id;
  }, at.staff);

  it('offers the accepted goods still to bill: not the rejects, not what a posted bill took back, a cancelled bill freeing its quantity (RAD-226)', async () => {
    const at = await setup();
    // 3 came in, 2 accepted and 1 rejected: nothing is left to receive, and the 2 accepted are offered, against their receipt.
    const first = await offered(at);
    expect([first.toReceive, first.toBill.map((b) => [b.receiptId, b.receiptLineId, b.qty])]).toEqual(['0.000', [[at.receiptId, at.receiptLineId, '2.000']]]);
    // A draft bill takes nothing off it (posting doesn't count drafts); a posted one does.
    const { id: draftId } = await draft(at, { lines: [goods(at, '1', '62000')], total: '65100' });
    expect((await offered(at)).toBill[0]?.qty).toBe('2.000');
    await post(at, draftId);
    expect((await offered(at)).toBill[0]?.qty).toBe('1.000');
    // The last accepted one billed: nothing is offered, though the rejected one could still be typed.
    const { id: rest } = await draft(at, { lines: [goods(at, '1', '62000')], total: '65100' });
    await post(at, rest);
    expect((await offered(at)).toBill).toEqual([]);
    // Cancelling a bill frees its quantity.
    await run((ctx) => cancelBillNow(ctx, { id: rest, businessDate: DATE, reason: 'Entered twice' }), at.staff);
    expect((await offered(at)).toBill[0]?.qty).toBe('1.000');
  });

  it('counts a return of the rejects as taking nothing off the accepted goods, and lists each receipt with goods left (RAD-226)', async () => {
    const at = await setup({ stock: {}, ordered: '6', received: { accepted: '2', rejected: '2' } });
    const batchId = await receivedBatch(at);
    const { id: back } = await run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.places.rejected,
      reason: 'Dented', notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] }),
    at.staff);
    await run((ctx) => postReturn(ctx, { id: back }), at.staff);
    // A return takes the rejects first (ADR-008 §8): the 2 accepted are still offered. 2 + 2 came in less 1 returned: 1 is to come.
    expect((await offered(at)).toBill.map((b) => b.qty)).toEqual(['2.000']);
    expect((await offered(at)).toReceive).toBe('3.000');
    // Two more come in on a second receipt, and 1 on a draft arrival: the draft counts against what is to come, not against billing.
    const second = await arrive(at, '2', true);
    await arrive(at, '1', false);
    const now = await offered(at);
    expect([now.toReceive, now.toBill.map((b) => [b.receiptId === second, b.qty])]).toEqual(['0.000', [[false, '2.000'], [true, '2.000']]]);
  });

  // RAD-158 PR 2b (ADR-009 §4): a transporter's charge deducted under 194C-O at booking. This file's suppliers have no PAN,
  // so it's the no-PAN 20%: 8,000.00 of the 40,000.00 freight. The supplier is owed the bill less it, and a cancel reverses it.
  it('deducts TDS on a bill’s service line at posting, the supplier owed the bill less it, and reverses it on cancel', async () => {
    const at = await setup();
    const [a] = (await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.accounts (name, type) select $1, 'expense' from p returning id`, [`Freight inward ${tag()}`])).rows;
    const expenseAccountId = a?.id ?? '';
    const { id: expenseCategoryId } = await run((ctx) => addExpenseCategory(ctx, { name: `Freight ${tag()}`, credit: 'allowed', blockedClause: null,
      accountIds: [expenseAccountId] }), at.staff);
    const tdsSectionId = (await su.query<{ id: string }>("select id from radcore.tds_sections where code = '194C-O'")).rows[0]?.id ?? '';
    const { id } = await draft(at, { lines: [{ ...freight('40000'), expenseCategoryId, expenseAccountId, tdsSectionId }], total: '47200' });
    expect((await post(at, id)).status).toBe('posted');
    const owed = (await pool.query('select total::text, tds::text, owed::text from radcore.purchase_bills where id = $1', [id])).rows;
    expect(owed).toEqual([{ total: '47200.00', tds: '8000.00', owed: '39200.00' }]);
    expect((await entryOf(at, id)).filter((l) => l.startsWith('Creditors') || l.startsWith('TDS'))).toEqual(['Creditors 0.00 39200.00', 'TDS Payable 0.00 8000.00']);
    // RAD-223: a bill owes its total less its TDS, so unpaid reads not_paid, not partly paid.
    const statusOf = async () => (await run((ctx) => listBillsPage(ctx, { limit: 10, filter: { supplierId: at.supplierId } }), at.staff)).items[0]?.paymentStatus;
    const settled = async (paymentStatus: 'not_paid' | 'partially_paid' | 'paid') => (await run((ctx) => listBillsPage(ctx,
      { limit: 10, filter: { supplierId: at.supplierId, paymentStatus } }), at.staff)).items.length;
    expect([await statusOf(), await settled('not_paid'), await settled('partially_paid'), await settled('paid')]).toEqual(['not_paid', 1, 0, 0]);
    const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
    const pay = (amount: string) => run(async (ctx) => {
      const { id: paymentId } = await recordPayment(ctx, { kind: 'payment', partyId: at.supplierId, businessDate: DATE,
        amount: moneyString().parse(amount), accountId: bank });
      await allocatePayment(ctx, { id: paymentId, businessDate: DATE, lines: [{ documentTable: 'purchase_bills', documentId: id,
        amount: moneyString().parse(amount) }] });
      return paymentId;
    }, { ...at.staff, role: 'owner' } as Principal); // past the supplier limit (D-050)
    // RAD-276 (Rule 37's list): what's unpaid is of the amount owed, so the TDS held back is never "unpaid".
    const listed = async () => (await run((ctx) => unpaidCreditOf(ctx, { asAt: '2027-06-30' }), at.staff))
      .items.filter((i) => i.documentId === id).map((i) => i.unpaid);
    // RAD-274: To pay's bill is what's owed too, net of TDS; its supplier's number only for who reads every purchase bill.
    const toPay = async (who = at.staff) => (await run((ctx) => toPayParty(ctx, { id: at.supplierId }), who)).bills
      .filter((b) => b.id === id).map((b) => [b.open, b.number === null]);
    expect(await toPay()).toEqual([['39200.00', false]]);
    expect(await toPay({ ...at.staff, ownScope: ['purchasing:read'] } as Principal)).toEqual([['39200.00', true]]);
    const first = await pay('39000');
    expect(await listed()).toEqual(['200.00']);
    expect(await toPay()).toEqual([['200.00', false]]);
    const second = await pay('200');
    expect(await listed()).toEqual([]);
    expect([await statusOf(), await settled('paid'), await settled('not_paid')]).toEqual(['paid', 1, 0]);
    const applied = (await su.query<{ id: string }>('select id from radcore.payment_allocations where payment_id = any($1::uuid[])', [[first, second]])).rows;
    for (const { id: allocationId } of applied) {
      await run((ctx) => reverseAllocation(ctx, { id: allocationId, businessDate: DATE, reason: 'Applied in error' }), at.staff);
    }
    await run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Entered twice' }), at.staff);
    expect((await pool.query("select coalesce(sum(amount), 0)::numeric(18, 2)::text as v from radcore.tds_deductions where source_id = $1", [id])).rows)
      .toEqual([{ v: '0.00' }]);
  });

  // The auditor on #452 (ADR-006 §1, ADR-008 §12): a bill with a TDS line takes its payee's row (step 3) before the stock
  // positions it revalues (step 4). With the supplier's row held elsewhere, posting waits there, and the position it would
  // revalue is still free; in the old order it held the position first and waited on the party.
  it('takes a TDS line’s payee before the stock positions it revalues', async () => {
    const at = await setup();
    const tdsSectionId = (await su.query<{ id: string }>("select id from radcore.tds_sections where code = '194C-O'")).rows[0]?.id ?? '';
    const { id } = await draft(at, { lines: [goods(at, '2', '62500'), { ...freight('1000'), tdsSectionId }], total: '132430' });
    const holder = await su.connect();
    try {
      await holder.query('begin');
      const pid = (await holder.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid;
      await holder.query('select id from radcore.parties where id = $1 for update', [at.supplierId]);
      const posting = post(at, id);
      // The posting waits on this row (as tools/party-lock.test.ts waits on its save).
      await vi.waitFor(async () => expect((await su.query<{ n: number }>(
        'select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows[0]?.n).toBe(1), { timeout: 10_000 });
      const probe = await su.connect();
      try {
        await probe.query('begin');
        const free = await probe.query('select 1 from radcore.stock_positions where item_id = $1 for update nowait', [at.itemId]);
        expect(free.rowCount).toBeGreaterThan(0);
      } finally {
        await probe.query('rollback');
        probe.release();
      }
      await holder.query('rollback');
      expect((await posting).status).toBe('posted');
    } finally {
      holder.release();
    }
  });

  // RAD-158 (the architect's ruling (a)): a bill owes its total less the TDS held back, and payments apply to that. TDS is
  // set here as posting will set it (RAD-158 PR 2b), past the posted-bill guard: F3's 131,250.00 with 1,250.00 held back
  // takes 130,000.00 and refuses a paisa more.
  it('applies payments to what a bill owes, its total less its TDS, and refuses a paisa more', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' });
    await post(at, id);
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("set local session_replication_role = replica");
      await c.query("update radcore.purchase_bills set tds = '1250' where id = $1", [id]);
      await c.query('commit');
    } finally {
      c.release();
    }
    expect((await pool.query('select total::text, owed::text from radcore.purchase_bills where id = $1', [id])).rows)
      .toEqual([{ total: '131250.00', owed: '130000.00' }]);
    const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
    const pay = (amount: string) => run(async (ctx) => {
      const { id: paymentId } = await recordPayment(ctx, { kind: 'payment', partyId: at.supplierId, businessDate: DATE, amount: moneyString().parse(amount),
        accountId: bank });
      await allocatePayment(ctx, { id: paymentId, businessDate: DATE, lines: [{ documentTable: 'purchase_bills', documentId: id,
        amount: moneyString().parse(amount) }] });
    }, { ...at.staff, role: 'owner' } as Principal); // past the supplier limit (D-050)
    expect(await code(pay('130000.01'))).toBe('allocation_exceeds_document');
    await pay('130000');
    const paid = await run((ctx) => getBillById(ctx, { id }), at.staff);
    expect(paid.open).toBe('0.00');
    // What the bill's page links to (RAD-278).
    const linked = { id: expect.any(String) as unknown, number: expect.any(String) as unknown };
    expect([paid.orders, paid.receipts, paid.payments]).toEqual([[linked], [linked], [linked]]);
    const noMoney = { ...at.staff, permissions: KEYS.filter((k) => k !== 'payments:read') } as Principal;
    expect((await run((ctx) => getBillById(ctx, { id }), noMoney)).payments).toEqual([]);
  });

  it('links only the orders and receipts the reader may see, and refuses their bill’s file without cost:read (RAD-278)', async () => {
    const at = await setup();
    // A bill of one person's on another's order and receipt: at own scope, they see the bill and neither of those.
    const other = await person(KEYS);
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' }, other);
    const b = await run((ctx) => getBillById(ctx, { id }), { ...other, ownScope: ['purchasing:read'] } as Principal);
    expect([b.orders, b.receipts]).toEqual([[], []]);
    const blind = { ...at.staff, permissions: ['purchasing:read'] } as Principal;
    for (const files of [purchaseBillFileService, supplierCreditFileService]) {
      expect(await code(run((ctx) => files.downloadLink(ctx, { id: randomUUID() }), blind))).toBe('forbidden');
      expect(await code(run((ctx) => files.downloadLink(ctx, { id: randomUUID() }), at.staff))).toBe('not_found');
    }
  });

  // RAD-223: a debit note alone settles a bill: `reversed`, not `paid`, on the list and on the bill's own read.
  it('reads a bill settled wholly by its debit note as reversed', async () => {
    const at = await setup();
    // The accepted two billed first, so the next bill is the reject's own.
    await post(at, (await draft(at, { lines: [goods(at, '2', '62000')], total: '130200' })).id);
    const { id } = await draft(at, { lines: [goods(at, '1', '62000')], total: '65100' });
    await post(at, id);
    const batchId = await receivedBatch(at);
    const { id: back } = await run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.places.rejected,
      reason: 'Dented', notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] }),
    at.staff);
    await run((ctx) => postReturn(ctx, { id: back }), at.staff);
    expect((await run((ctx) => getBillById(ctx, { id }), at.staff)).paymentStatus).toBe('reversed');
    expect((await run((ctx) => listBillsPage(ctx, { limit: 10, filter: { supplierId: at.supplierId, paymentStatus: 'reversed' } }), at.staff))
      .items.map((b) => b.id)).toEqual([id]);
  });

  // The architect on RAD-143: the bill list's open amount and `open` filter, for applying a payment out on screen. F3's
  // bill (131,250.00) with 100,000.00 of a payment allocated to it reads 31,250.00 open, through the real route; paid in
  // full, it leaves the open list; a draft is never on it.
  it('lists a supplier’s open bills with what is left to pay on each, through the route', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' });
    await post(at, id);
    await draft(at, { lines: [goods(at, '1', '62000')], total: '65100' });
    const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
    const pay = (amount: string) => run(async (ctx) => {
      const { id: paymentId } = await recordPayment(ctx, { kind: 'payment', partyId: at.supplierId, businessDate: DATE, amount: moneyString().parse(amount),
        accountId: bank });
      await allocatePayment(ctx, { id: paymentId, businessDate: DATE, lines: [{ documentTable: 'purchase_bills', documentId: id,
        amount: moneyString().parse(amount) }] });
    }, { ...at.staff, role: 'owner' } as Principal); // past the supplier limit (D-050)
    await pay('100000');
    const config = loadConfig(testSettings(), 'api');
    const app = createApp(config, { info: () => undefined, error: () => undefined }, { db, authenticate: async () => at.staff, routes: purchasingRoutes });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const list = async (filter: object) => {
        const res = await fetch(`http://127.0.0.1:${server.port}/purchasing/bills?input=${encodeURIComponent(JSON.stringify({ filter, limit: 50 }))}`,
          { headers: { origin: config.publicOrigin, 'sec-fetch-site': 'same-origin' } });
        expect(res.status).toBe(200);
        return ((await res.json()) as { items: { id: string; status: string; open: string | null }[] }).items;
      };
      const all = await list({ supplierId: at.supplierId });
      expect(all.map((b) => [b.status, b.open]).sort()).toEqual([['draft', null], ['posted', '31250.00']]);
      expect((await list({ supplierId: at.supplierId, open: true })).map((b) => [b.id, b.open])).toEqual([[id, '31250.00']]);
      const page = await fetch(`http://127.0.0.1:${server.port}/purchasing/bills/${id}`, { headers: { origin: config.publicOrigin, 'sec-fetch-site': 'same-origin' } });
      expect(await page.json()).toMatchObject({ open: '31250.00', paymentStatus: 'partially_paid' });
      await pay('31250');
      expect(await list({ supplierId: at.supplierId, open: true })).toEqual([]);
    } finally {
      await server.stop();
    }
  });

  it('waits for bills:approve on a line 2.01% over its PO rate, posts one 2.00% over, and someone else’s approval posts it', async () => {
    const at = await setup();
    const approver = await person(['purchasing:read', 'bills:approve', 'cost:read']);
    const { id: within } = await draft(at, { lines: [goods(at, '1', '63240')], total: '66402' });
    expect((await post(at, within)).status).toBe('posted');
    const { id: over } = await draft(at, { lines: [goods(at, '1', '63246.20')], total: '66409' });
    const asked = await post(at, over);
    expect([asked.status, asked.number]).toEqual(['pending_approval', null]);
    expect((await run((ctx) => getBillById(ctx, { id: over }), at.staff)).awaitingApproval).toBe(true);
    expect(await code(run((ctx) => decideApproval(ctx, billApproval, asked.approvalId ?? '', { decision: 'approve',
      versionHash: asked.versionHash ?? '' }), at.staff))).toBe('own_request');
    await run((ctx) => decideApproval(ctx, billApproval, asked.approvalId ?? '', { decision: 'approve', versionHash: asked.versionHash ?? '' }), approver);
    expect((await run((ctx) => getBillById(ctx, { id: over }), at.staff)).status).toBe('posted');
  });

  // RAD-267 (ADR-008 §7a): a composition or unregistered supplier can't charge GST, so F3's bill is stated without it, all of
  // the 1,000.00 difference goes to stock, and there's nothing to claim.
  it('works out a composition or unregistered supplier’s bill at 0% GST, claiming nothing', async () => {
    for (const kind of ['composition', 'unregistered'] as const) {
      const at = await setup({ ordered: '3', received: { accepted: '2', rejected: '1' }, supplier: kind });
      const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '125000' });
      expect((await post(at, id)).status).toBe('posted');
      expect(await entryOf(at, id)).toEqual([`Creditors 0.00 125000.00`, `Goods Received Not Billed 124000.00 0.00`, `Stock in Hand 1000.00 0.00`].sort());
      expect(await position(at.itemId, at.places.stores)).toEqual({ qty: '4', value: '245000.00' });
      expect((await pool.query(`select credit_cgst, credit_sgst, credit_igst, credit_reason from radcore.purchase_bill_lines where bill_id = $1`, [id])).rows)
        .toEqual([{ credit_cgst: '0.00', credit_sgst: '0.00', credit_igst: '0.00', credit_reason: 'supplier_kind' }]);
    }
  });

  // An order placed with GST doesn't hold its bill to it: the bill takes the supplier as it stands (RAD-267).
  it('bills an order stored with GST at 0% once its supplier can’t charge it', async () => {
    const at = await setup();
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.parties set gstin = null from p where id = $1`,
      [at.supplierId]);
    const { id } = await draft({ ...at, supplierGstin: null }, { lines: [goods(at, '2', '62000')], total: '124000' });
    expect((await post(at, id)).status).toBe('posted');
    expect((await run((ctx) => getBillById(ctx, { id }), at.staff)).amounts.cgst).toBe('0.00');
  });

  // RAD-152 (ADR-009 §2): a transporter's bill, of charges only, posts each to its expense category's account, its credit
  // by the category's rule, and needs no approval for charges with no goods to share them.
  it('posts a bill of charges only to each charge’s expense account, claiming its GST unless the category blocks it', async () => {
    const at = await setup();
    const category = async (credit: 'allowed' | 'blocked') => {
      const [a] = (await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.accounts (name, type) select $1, 'expense' from p returning id`, [`Freight inward ${tag()}`])).rows;
      const accountId = a?.id ?? '';
      const { id } = await run((ctx) => addExpenseCategory(ctx, { name: `Freight ${tag()}`, credit, blockedClause: credit === 'blocked' ? '(b)(i)' : null,
        accountIds: [accountId] }), at.staff);
      return { expenseCategoryId: id, expenseAccountId: accountId };
    };
    const allowed = await category('allowed');
    const { id } = await draft(at, { lines: [{ ...freight('1000'), ...allowed }], total: '1180' });
    expect((await post(at, id)).status).toBe('posted');
    const account = (await su.query<{ name: string }>('select name from radcore.accounts where id = $1', [allowed.expenseAccountId])).rows[0]?.name ?? '';
    expect(await entryOf(at, id)).toEqual([`Creditors 0.00 1180.00`, `Input CGST 90.00 0.00`, `Input SGST 90.00 0.00`, `${account} 1000.00 0.00`].sort());
    // Cancelled, it's mirrored: over its entries the expense account, Input GST and Creditors are each back to 0 (the
    // auditor on #436).
    await run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Entered twice' }), at.staff);
    const net = await pool.query<{ v: string }>(`select coalesce(sum(l.debit - l.credit), 0)::numeric(18, 2)::text as v from radcore.journal_lines l
      join radcore.journal_entries e on e.id = l.entry_id where e.source_id = $1 group by l.account_id`, [id]);
    expect(net.rows.map((r) => r.v)).toEqual(['0.00', '0.00', '0.00', '0.00']);
    expect((await pool.query('select status, cancel_entry_id is not null as mirrored from radcore.purchase_bills where id = $1', [id])).rows)
      .toEqual([{ status: 'cancelled', mirrored: true }]);
    // GSTR-3B reads it twice through gst_inward_lines (RAD-155): its credit on its day, and taken back on its cancel's.
    expect((await pool.query(`select sign, document_date::text d, credit_cgst::text c, credit_reason r from radcore.gst_inward_lines
      where document_id = $1 order by sign desc`, [id])).rows).toEqual([{ sign: 1, d: DATE, c: '90.00', r: null }, { sign: -1, d: DATE, c: '90.00', r: null }]);
    // auditor-2 on #485: a March invoice booked on 15 November claims nothing (section 16(4), time_barred); its tax is the cost.
    const { id: late } = await draft(at, { lines: [{ ...freight('1000'), ...allowed }], total: '1180', invoiceDate: '2026-03-20' });
    expect((await post(at, late)).status).toBe('posted');
    expect(await entryOf(at, late)).toEqual([`Creditors 0.00 1180.00`, `${account} 1180.00 0.00`].sort());
    expect((await pool.query('select credit_reason from radcore.purchase_bill_lines where bill_id = $1', [late])).rows).toEqual([{ credit_reason: 'time_barred' }]);
    const blocked = await category('blocked');
    const { id: kept } = await draft(at, { lines: [{ ...freight('1000'), ...blocked }], total: '1180' });
    expect((await post(at, kept)).status).toBe('posted');
    const keptAccount = (await su.query<{ name: string }>('select name from radcore.accounts where id = $1', [blocked.expenseAccountId])).rows[0]?.name ?? '';
    expect(await entryOf(at, kept)).toEqual([`Creditors 0.00 1180.00`, `${keptAccount} 1180.00 0.00`].sort());
    expect((await pool.query('select credit_reason from radcore.purchase_bill_lines where bill_id = $1', [kept])).rows).toEqual([{ credit_reason: 'blocked' }]);
    // No category on a charges-only bill, and an account its category doesn't post to.
    const { id: bare } = await draft(at, { lines: [freight('1000')], total: '1180' });
    expect(await code(post(at, bare))).toBe('charge_needs_category');
    expect(await code(draft(at, { lines: [{ ...freight('1000'), expenseCategoryId: allowed.expenseCategoryId, expenseAccountId: blocked.expenseAccountId }],
      total: '1180' }))).toBe('not_in_category');
  });

  it('spreads freight over the goods into the price difference, within the tolerance', async () => {
    const at = await setup();
    // 2 at the PO rate, and 1,000.00 freight (0.8% of the goods) at 18%: the freight is the whole difference, to stock.
    const { id } = await draft(at, { lines: [goods(at, '2', '62000'), freight('1000')], total: '131380' });
    expect((await post(at, id)).status).toBe('posted');
    expect(await position(at.itemId, at.places.stores)).toEqual({ qty: '4', value: '245000.00' });
  });

  it('refuses a bill with no file, one naming no receipt yet, and a stated total that doesn’t match', async () => {
    const at = await setup();
    const { id: noFile } = await draft(at, { lines: [goods(at, '2', '62000')], total: '130200', file: false });
    expect(await code(post(at, noFile))).toBe('bill_file_required');
    const { id: early } = await draft(at, { lines: [goods(at, '2', '62000', null)], total: '130200' });
    expect(await code(post(at, early))).toBe('goods_not_received');
    expect((await run((ctx) => getBillById(ctx, { id: early }), at.staff)).status).toBe('draft');
    const { id: wrong } = await draft(at, { lines: [goods(at, '2', '62000')], total: '130500' });
    expect(await code(post(at, wrong))).toBe('total_mismatch');
  });

  it('stops an own-scope person billing past what a colleague’s posted bill has billed of the same receipt line', async () => {
    // The PO and receipt are the own-scope person's; a colleague at all scope bills all 3 first, out of their sight.
    const own = await person(KEYS, ['purchasing:read', 'bills:write']);
    const at = await setup(undefined, own);
    const colleague = await person(KEYS);
    const { id } = await draft(at, { lines: [goods(at, '3', '62000')], total: '195300' }, colleague);
    await post(at, id, colleague);
    // Still counted for them (billed.ts reads every posted bill): one more is over_received.
    const { id: second } = await draft(at, { lines: [goods(at, '1', '62000')], total: '65100' }, own);
    expect(await code(post(at, second, own))).toBe('over_received');
  });

  // The auditor on #380: a bill takes its POs FOR SHARE and only its receipts FOR UPDATE, so while another bill on the
  // same PO holds it FOR SHARE (as both do, mid-save), this one still posts: a FOR UPDATE on the receipts' join would also
  // take the PO, wait on that share, and the two bills would deadlock.
  it('posts a bill while another save holds its PO FOR SHARE, as a second bill on that PO does', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62000')], total: '130200' });
    const holder = new pg.Client({ connectionString: superUrl });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select id from radcore.purchase_orders where id = $1 for share', [at.orderId]);
      expect(await code(post(at, id))).toBe('ok');
      await holder.query('commit');
    } finally {
      await holder.end();
    }
  });

  // The auditor on #380: once the reject has left its rejects place (requalified into Stores, #372), its difference goes
  // where the goods are now, by ADR-006 §4, instead of refusing the bill nothing_to_revalue.
  it('sends a requalified reject’s difference to where it went, not to its emptied rejects place', async () => {
    const at = await setup();
    const batchId = (await pool.query<{ id: string }>(`select b.id from radcore.batches b join radcore.stock_movements m on m.item_id = b.item_id
      where b.item_id = $1 and m.location_id = $2 and b.batch_no <> 'OPEN' limit 1`, [at.itemId, at.places.rejected])).rows[0]?.id ?? null;
    await run((ctx) => requalifyTransfer(ctx, { fromId: at.places.rejected, toId: at.places.stores, businessDate: DATE, reason: 'Panel fixed',
      condition: 'new', lines: [{ itemId: at.itemId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] }), at.staff);
    // All 3 billed at 62,500.00 (0.81% over, within the tolerance): 1,500.00 over what was accrued, all to Stores, which
    // holds the 2 opening, the 2 accepted and the requalified 1.
    const { id } = await draft(at, { lines: [goods(at, '3', '62500')], total: '196875' });
    expect(await code(post(at, id))).toBe('ok');
    expect(await position(at.itemId, at.places.stores)).toEqual({ qty: '5', value: '307500.00' });
    expect(await position(at.itemId, at.places.rejected)).toEqual({ qty: '0', value: '0.00' });
    expect(await grni(at)).toBe('0.00');
  });

  // Sells `qty` from a place, batch by batch, as a delivery would: issued at the average.
  const sell = async (at: At, locationId: string, qty: number) => {
    const { rows } = await pool.query<{ batch_id: string; q: string }>(`select smb.batch_id, sum(case m.direction when 'out' then -smb.qty else smb.qty end)::int::text as q
      from radcore.stock_movement_batches smb join radcore.stock_movements m on m.id = smb.movement_id
      where m.item_id = $1 and m.location_id = $2 group by smb.batch_id having sum(case m.direction when 'out' then -smb.qty else smb.qty end) > 0
      order by smb.batch_id`, [at.itemId, locationId]);
    let left = qty;
    const batches = rows.flatMap((r) => {
      const take = Math.min(left, Number(r.q));
      left -= take;
      return take > 0 ? [{ batchId: r.batch_id, qty: q(String(take)) }] : [];
    });
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      outs: [{ itemId: at.itemId, locationId, qty: q(String(qty)), batches }] }), at.staff);
  };
  const undoneBy = (at: At, billId: string) => run(async (ctx) => {
    const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: DATE, kind: 'revaluation' } });
    const id = page.items.find((e) => e.source.id === billId)?.id;
    return id === undefined ? [] : (await journalEntryById(ctx, { id })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).sort();
  }, at.staff);

  // The architect on RAD-138: a cancel takes the price difference back by ADR-006 §4's split as things stand now. With
  // every unit sold since, its 1,000.00 comes back from Cost of Goods Sold, and Stores, at 0, isn't revalued (0044).
  it('cancels a bill after its goods were all sold: the stock share comes back from COGS, and nothing is revalued at 0', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' });
    await post(at, id);
    await sell(at, at.places.stores, 4);
    expect(await code(run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Wrong supplier' }), at.staff))).toBe('ok');
    expect(await position(at.itemId, at.places.stores)).toEqual({ qty: '0', value: '0.00' });
    expect(await undoneBy(at, id)).toEqual(['Cost of Goods Sold 0.00 1000.00', 'Stock in Hand 1000.00 0.00']);
    expect(await grni(at)).toBe('186000.00');
  });

  // Some sold: 1 left of the 2 the share covered, so half of it, 500.00, comes back from Stores, and 500.00 from COGS.
  it('cancels a bill after some of its goods were sold: half from the one still there, half from COGS', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' });
    await post(at, id);
    await sell(at, at.places.stores, 3);
    const before = await position(at.itemId, at.places.stores);
    await run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Wrong supplier' }), at.staff);
    const after = await position(at.itemId, at.places.stores);
    expect([before?.qty, after?.qty, (Number(before?.value) - Number(after?.value)).toFixed(2)]).toEqual(['1', '1', '500.00']);
    expect(await undoneBy(at, id)).toEqual(['Cost of Goods Sold 0.00 500.00', 'Stock in Hand 500.00 0.00']);
  });

  // ADR-006 §1 (the auditor on #380): a cancel holds the stock positions before any series' turn, so while another save
  // holds the item's Stores position, the cancel waits on it holding no journal turn.
  it('waits for the item’s stock before it takes the journal’s turn when cancelling', async () => {
    const at = await setup();
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250' });
    await post(at, id);
    const holder = await su.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from radcore.stock_positions where item_id = $1 and location_id = $2 for update', [at.itemId, at.places.stores]);
      const pid = (await holder.query<{ pid: number }>('select pg_backend_pid() pid')).rows[0]?.pid;
      const cancelling = code(run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Wrong supplier' }), at.staff));
      await vi.waitFor(async () => expect((await su.query<{ n: number }>(
        'select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows[0]?.n).toBe(1), { timeout: 10_000 });
      const waiter = (await su.query<{ pid: number }>('select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows[0]?.pid;
      const held = await turnsHeldBy(su, waiter, [JOURNAL_SERIES.key, BILL_SERIES.key]);
      await holder.query('commit');
      expect([held, await cancelling]).toEqual([0, 'ok']);
    } finally {
      await holder.query('rollback').catch(() => undefined);
      holder.release();
    }
  });

  // RAD-166: an opening bill committed while posting waits for the journal's turn, after the draft's checks passed.
  it('refuses a number an opening bill takes while the posting waits for the journal’s turn', async () => {
    const at = await setup();
    const number = `INV/${tag()}`;
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250', number });
    const holder = await su.connect();
    try {
      await holder.query('begin');
      await holder.query("select pg_advisory_xact_lock(hashtextextended('numbering.' || $1, 0))", [JOURNAL_SERIES.key]);
      const pid = (await holder.query<{ pid: number }>('select pg_backend_pid() pid')).rows[0]?.pid;
      let poster: number | undefined;
      const posting = code(run(async (ctx) => {
        const { rows } = (await rawOf(ctx.tx).execute(sql`select pg_backend_pid() pid`)) as unknown as { rows: { pid: number }[] };
        poster = rows[0]?.pid;
        return postBillNow(ctx, { id });
      }, at.staff));
      // Behind the holder itself, or behind another file's save that has a lock this one needs while it too waits for the
      // journal's turn: the holder lets go only once this posting waits, so a direct wait alone could never come.
      await vi.waitFor(async () => expect((await su.query<{ behind: boolean }>(`with recursive behind(pid) as (select $1::int
        union select a.pid from pg_stat_activity a join behind b on b.pid = any(pg_blocking_pids(a.pid)))
        select $2::int in (select pid from behind) as behind`, [pid, poster ?? 0])).rows[0]?.behind).toBe(true), { timeout: 10_000 });
      await holder.query("select set_config('app.principal', 'system:test', true)");
      await holder.query(`insert into radcore.opening_bills (party_id, business_date, number, document_date, total, due_date, place_of_supply)
        values ($1, $2, $3, $2, 1, $2, '27')`, [at.supplierId, DATE, number]);
      await holder.query('commit');
      expect(await posting).toBe('duplicate_bill');
    } finally {
      await holder.query('rollback').catch(() => undefined);
      // No entry behind it, so it goes before another file's books check reads the shared database.
      await holder.query('begin');
      await holder.query("set local session_replication_role = 'replica'");
      await holder.query('delete from radcore.opening_bills where party_id = $1', [at.supplierId]);
      await holder.query('commit');
      holder.release();
    }
  });

  // D-105: a unit gone since the bill keeps its cost, its share back from Cost of Goods Sold; the other goes back to the
  // receipt's rate, and the receipt can't be cancelled with a unit gone.
  it('cancels a bill with one of its units gone, and then refuses to cancel its receipt', async () => {
    const serials = [1, 2].map((n) => `SB-${n}-${tag()}`);
    const at = await setup({ stock: {}, ordered: '2', received: { accepted: '2', rejected: '0' }, serials });
    const { id } = await draft(at, { lines: [goods(at, '2', '63000')], total: '132300' });
    await post(at, id);
    const batchId = await receivedBatch(at);
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, outs: [{ itemId: at.itemId,
      locationId: at.places.stores, qty: q('1'), batches: [{ batchId, qty: q('1') }], units: [{ serialNo: serials[0] ?? '' }], unitEvent: 'scrapped' }] }), at.staff);
    await run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Test' }), at.staff);
    expect(await position(at.itemId, at.places.stores)).toEqual({ qty: '1', value: '62000.00' });
    expect(await code(run((ctx) => cancelReceiptNow(ctx, { id: at.receiptId, businessDate: DATE, reason: 'Test' }), at.staff))).toBe('receipt_in_use');
  });

  it('keeps a billed receipt (receipt_in_use), and cancels a bill back, its price difference and entry mirrored, its number reusable', async () => {
    const at = await setup();
    const number = `INV/${tag()}`;
    const { id } = await draft(at, { lines: [goods(at, '2', '62500')], total: '131250', number });
    await post(at, id);
    expect(await code(run((ctx) => cancelReceiptNow(ctx, { id: at.receiptId, businessDate: DATE, reason: 'Test' }), at.staff))).toBe('receipt_in_use');
    await run((ctx) => cancelBillNow(ctx, { id, businessDate: DATE, reason: 'Entered against the wrong PO' }), at.staff);
    expect(await position(at.itemId, at.places.stores)).toEqual({ qty: '4', value: '244000.00' });
    expect(await grni(at)).toBe('186000.00');
    // A cancelled bill's number can be entered again (RC-023).
    expect(await code(draft(at, { lines: [goods(at, '2', '62500')], total: '131250', number }))).toBe('ok');
  });
  // RAD-153 (ADR-010 §4, F31): a charge whose SAC a reverse-charge rule covers, from a supplier it covers, on the supplier's
  // invoice date, carries no tax on the supplier's bill: we owe it (RCM Payable) and its credit waits for the payment (RCM
  // Credit Pending). Each test rates and rules SAC codes of its own, under 99 with 8 digits, which no seeded rule covers.
  describe('reverse charge', () => {
    const code_ = code;
    /** A SAC of the test's own, 8 digits under 99, that no rule covers yet: a seeded one ('99821', '99852', …) or another
     * test's would put its line under reverse charge (rcm_bill_has_tax, the flake on #490). */
    const sac = async (): Promise<string> => {
      const s = `99${String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0')}`;
      const covered = (await su.query('select 1 from radcore.rcm_rules where starts_with($1, prefix)', [s])).rowCount ?? 0;
      return covered === 0 ? s : sac();
    };
    const ruled = async (at: At, from: string, supplier: 'any' | 'unregistered' = 'any') => {
      const code = await sac();
      await run(async (ctx) => {
        await putGstRate(ctx, { hsn: code, effectiveFrom: '2026-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
        await putRcmRule(ctx, { prefix: code, supplier, effectiveFrom: from, source: 'Test', note: null, confirmed: false, reason: 'Test' });
      }, at.staff);
      return code;
    };
    const transport = (code: string) => ({ kind: 'charge' as const, charge: 'freight' as const, description: 'Transport', hsn: code,
      amount: moneyString().parse('2000') });
    const rcmOf = async (billId: string) => (await pool.query<{ cgst: string; sgst: string; igst: string; rcm: string | null; credit: string | null }>(
      `select cgst::text, sgst::text, igst::text, rcm_cgst::text || '/' || rcm_sgst::text || '/' || rcm_igst::text as rcm,
        credit_cgst::text || '/' || credit_sgst::text || '/' || credit_igst::text as credit
      from radcore.purchase_bill_lines where bill_id = $1 and kind = 'charge'`, [billId])).rows[0];

    it('books F31’s entry for freight: Dr RCM Credit Pending 100.00, Cr RCM CGST and SGST Payable 50.00 each, the supplier’s bill without it', async () => {
      const at = await setup();
      const code = await ruled(at, DATE);
      // Goods 124,000.00 with 6,200.00 of the supplier's GST, and freight 2,000.00 (within the tolerance) with none.
      const { id } = await draft(at, { lines: [goods(at, '2', '62000'), transport(code)], total: '132200' });
      await post(at, id);
      expect(await entryOf(at, id)).toEqual(['Creditors 0.00 132200.00', 'Goods Received Not Billed 124000.00 0.00', 'Input CGST 3100.00 0.00',
        'Input SGST 3100.00 0.00', 'RCM CGST Payable 0.00 50.00', 'RCM Credit Pending 100.00 0.00', 'RCM SGST Payable 0.00 50.00',
        'Stock in Hand 2000.00 0.00'].sort());
      expect(await rcmOf(id)).toEqual({ cgst: '0.00', sgst: '0.00', igst: '0.00', rcm: '50.00/50.00/0.00', credit: '50.00/50.00/0.00' });
      const read = await run((ctx) => getBillById(ctx, { id }), at.staff);
      expect(read.lines[1]?.amounts.reverseCharge).toEqual({ cgst: '50.00', sgst: '50.00', igst: '0.00' });
    });

    // F31 exactly (ADR-010 §4), on a transporter's bill of charges only (RAD-152's service bill): Dr Freight 10,000.00,
    // Dr RCM Credit Pending 500.00, Cr Creditors 10,000.00, Cr RCM CGST and SGST Payable 250.00 each; blocked, the tax is cost.
    it('books F31 exactly on a service bill, and on a blocked category owes the tax and claims none; the bill read sums what we owe', async () => {
      const at = await setup();
      const code = await ruled(at, DATE);
      const category = async (credit: 'allowed' | 'blocked') => {
        const [a] = (await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
          insert into radcore.accounts (name, type) select $1, 'expense' from p returning id`, [`Freight inward ${tag()}`])).rows;
        const accountId = a?.id ?? '';
        const { id } = await run((ctx) => addExpenseCategory(ctx, { name: `Freight ${tag()}`, credit, blockedClause: credit === 'blocked' ? '(b)(i)' : null,
          accountIds: [accountId] }), at.staff);
        const name = (await su.query<{ name: string }>('select name from radcore.accounts where id = $1', [accountId])).rows[0]?.name ?? '';
        return { pair: { expenseCategoryId: id, expenseAccountId: accountId }, name };
      };
      const f31 = { ...transport(code), amount: moneyString().parse('10000') };
      const allowed = await category('allowed');
      const { id } = await draft(at, { lines: [{ ...f31, ...allowed.pair }], total: '10000' });
      expect((await post(at, id)).status).toBe('posted');
      expect(await entryOf(at, id)).toEqual([`${allowed.name} 10000.00 0.00`, 'Creditors 0.00 10000.00', 'RCM CGST Payable 0.00 250.00',
        'RCM Credit Pending 500.00 0.00', 'RCM SGST Payable 0.00 250.00'].sort());
      expect((await run((ctx) => getBillById(ctx, { id }), at.staff)).amounts.reverseCharge).toEqual({ cgst: '250.00', sgst: '250.00', igst: '0.00' });
      const blocked = await category('blocked');
      const { id: kept } = await draft(at, { lines: [{ ...f31, ...blocked.pair }], total: '10000' });
      await post(at, kept);
      expect(await entryOf(at, kept)).toEqual([`${blocked.name} 10500.00 0.00`, 'Creditors 0.00 10000.00', 'RCM CGST Payable 0.00 250.00',
        'RCM SGST Payable 0.00 250.00'].sort());
      expect(await rcmOf(kept)).toEqual({ cgst: '0.00', sgst: '0.00', igst: '0.00', rcm: '250.00/250.00/0.00', credit: '0.00/0.00/0.00' });
      // A bill with no reverse charge has none to show.
      const plain = await draft(at, { lines: [goods(at, '2', '62000')], total: '130200' });
      expect((await run((ctx) => getBillById(ctx, { id: plain.id }), at.staff)).amounts.reverseCharge).toBeNull();
    });

    it('applies a rule from its own date only: a bill dated the day before carries the supplier’s tax', async () => {
      const at = await setup();
      const code = await ruled(at, '2026-11-16');
      const { id } = await draft(at, { lines: [goods(at, '2', '62000'), transport(code)], total: '132300' });
      await post(at, id);
      expect(await rcmOf(id)).toEqual({ cgst: '50.00', sgst: '50.00', igst: '0.00', rcm: null, credit: '50.00/50.00/0.00' });
    });

    it('refuses a supplier’s bill that charges the tax we owe (rcm_bill_has_tax), and only that', async () => {
      const at = await setup();
      const code = await ruled(at, DATE);
      const { id } = await draft(at, { lines: [goods(at, '2', '62000'), transport(code)], total: '132300' });
      expect(await code_(post(at, id))).toBe('rcm_bill_has_tax');
      const other = await draft(at, { lines: [goods(at, '2', '62000'), transport(code)], total: '132600' });
      expect(await code_(post(at, other.id))).toBe('total_mismatch');
    });

    // RAD-267: an ordinary charge of theirs is at 0, a reverse-charge one still owes our tax at the real rate.
    it('charges no GST on a composition or unregistered supplier’s ordinary charge, and still owes it under reverse charge', async () => {
      for (const supplier of ['composition', 'unregistered'] as const) {
        const at = await setup({ ordered: '2', received: { accepted: '2', rejected: '0' }, supplier });
        const plain = await sac();
        await run((ctx) => putGstRate(ctx, { hsn: plain, effectiveFrom: '2026-04-01', rate: percentString().parse('18'), source: 'Test', note: null, reason: 'Test' }), at.staff);
        const hundred = { ...transport(plain), amount: moneyString().parse('100') };
        const wrong = await draft(at, { lines: [goods(at, '2', '62000'), hundred], total: '124118' });
        expect(await code_(post(at, wrong.id))).toBe('total_mismatch');
        const { id } = await draft(at, { lines: [goods(at, '2', '62000'), hundred], total: '124100' });
        expect(await code_(post(at, id))).toBe('ok');
        expect(await rcmOf(id)).toEqual({ cgst: '0.00', sgst: '0.00', igst: '0.00', rcm: null, credit: '0.00/0.00/0.00' });
        const owed = await draft(at, { lines: [transport(await ruled(at, DATE))], total: '2000' });
        const amounts = (await run((ctx) => getBillById(ctx, { id: owed.id }), at.staff)).amounts;
        expect([amounts.cgst, amounts.reverseCharge]).toEqual(['0.00', { cgst: '50.00', sgst: '50.00', igst: '0.00' }]);
      }
    });

    it('follows the rule’s supplier: an unregistered-only rule passes over a registered supplier', async () => {
      const at = await setup();
      const code = await ruled(at, DATE, 'unregistered');
      const { id } = await draft(at, { lines: [goods(at, '2', '62000'), transport(code)], total: '132300' });
      expect(await code_(post(at, id))).toBe('ok');
    });

    it('takes an overseas supplier for services only: a PO needs its currency, no goods line (overseas_services_only), and its charge is IGST reverse charge', async () => {
      const at = await setup();
      const code = await sac();
      const made = await run(async (ctx) => {
        await putGstRate(ctx, { hsn: code, effectiveFrom: '2026-04-01', rate: percentString().parse('18'), source: 'Test', note: null, reason: 'Test' });
        return addParty(ctx, { name: `Ads abroad ${tag()}`, kinds: ['supplier'], gstin: null, pan: null, composition: false, overseas: true,
          stateCode: '96', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      }, at.staff);
      expect(await code_(run((ctx) => addOrder(ctx, { supplierId: made.id, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('100') }] }), at.staff))).toBe('currency_needed');
      const bill = (lines: Parameters<typeof addBill>[1]['lines']) => run((ctx) => addBill(ctx, { supplierId: made.id, businessDate: DATE,
        supplierInvoiceNumber: `META/${tag()}`, supplierInvoiceDate: DATE, supplierGstin: null, statedTotal: moneyString().parse('2000'), fileId: null,
        notes: null, lines }), at.staff);
      expect(await code_(bill([goods(at, '1', '62000')]))).toBe('overseas_services_only');
      // No rule covers its SAC: an import of services is reverse charge whatever the rules say, and always IGST.
      // A bill of charges only names each charge's category and account.
      const account = (await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.accounts (name, type) select $1, 'expense' from p returning id`, [`Ads ${tag()}`])).rows[0]?.id ?? '';
      const { id: category } = await run((ctx) => addExpenseCategory(ctx, { name: `Ads ${tag()}`, credit: 'allowed', blockedClause: null,
        accountIds: [account] }), at.staff);
      const { id } = await bill([{ ...transport(code), charge: 'other' as const, description: 'Advertising', expenseCategoryId: category,
        expenseAccountId: account }]);
      const read = await run((ctx) => getBillById(ctx, { id }), at.staff);
      expect([read.amounts.total, read.lines[0]?.amounts.reverseCharge]).toEqual(['2000.00', { cgst: '0.00', sgst: '0.00', igst: '360.00' }]);
      // RAD-268: posted, it keeps that the supplier was overseas, whatever the party is edited into.
      const ready = await file();
      await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.purchase_bills set file_id = $2 from p where id = $1`,
        [id, ready]);
      expect((await post(at, id)).status).toBe('posted');
      const before = await inward(id);
      expect(before.map((r) => [r['overseas'], r['rcm_igst']])).toEqual([[true, '360.00']]);
      await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.parties set overseas = false, state_code = '29' from p
        where id = $1`, [made.id]);
      expect(await inward(id)).toEqual(before);
    });
  });
});
