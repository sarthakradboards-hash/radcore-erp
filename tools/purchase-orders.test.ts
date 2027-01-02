// RAD-136 (M4-01; ADR-008 §1, §3, §5, §13, §15) on a real PostgreSQL, as the runtime login: purchase orders. A PO is
// drafted for a supplier, then placed: at once within its placer's role limit, else by someone else's approval under
// purchasing:approve, which places it. A placed PO keeps its supplier and date, and isn't raised past what was approved
// or its placer's limit. Each test makes its own supplier, item and role, so the shuffled order doesn't matter.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, changeParty, getPartyById, openFinancialYear } from '@radcore/lib-accounts';
import { PURCHASE_ORDER_STATUSES, STATE_TRANSITIONS, dec, gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, decideApproval, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addOrder, addReceipt, addShipment, cancelOrder, cancelReceiptNow, changeShipment, dropShipment, changeOrder, closeOrder, dropOrder, getOrderById, getReceiptById, getShipmentById, shareOut, listOrderLimits, listOrdersPage, orderApproval, placeOrder,
  postReceipt, purchaseOrderPrint, purchasingCounts, setOrderLimit,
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
const KEYS = ['purchasing:read', 'purchasing:write', 'parties:write', 'parties:manage', 'items:write', 'cost:read', 'gst:write'];
// A GSTIN belongs to one party and the test database is shared, so the letters are random too: no counter (RC-222).
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const gstin = () => {
  const first14 = `27${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return `${first14}${gstinCheckChar(first14)}`;
};
const tag = () => randomBytes(6).toString('hex').toUpperCase();
// 2 × 50,000.00 at 5% GST: 1,05,000.00 with tax.
const line = (itemId: string, qty = '2', rate = '50000') => ({ itemId, qty: quantityString().parse(qty), rate: unitPriceString().parse(rate) });

describe.skipIf(!url || !superUrl)('purchase orders', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

  // A role of the test's own, with a PO limit when `limit` is given, so no built-in role another file reads changes.
  const role = async (limit?: string): Promise<string> => {
    const key = `t_${[...randomBytes(10)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`;
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [key]);
      if (limit !== undefined) await c.query('insert into radcore.purchase_order_limits (role, max_total) values ($1, $2)', [key, limit]);
      await c.query('commit');
    } finally {
      c.release();
    }
    return key;
  };
  // A person, made now in a transaction of its own, as the approval engine reads their account's age (RAD-38).
  const newUser = async (permissions: string[], roleKey: string): Promise<Principal> => {
    const { rows } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Test person', $2 from p returning id`,
    [`buying-${randomUUID()}@example.test`, roleKey]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions, role: roleKey };
  };
  const placer = async (limit?: string) => newUser(KEYS, await role(limit));
  // Saving a shipment takes bills:write, which its service checks again on the row.
  const importer = async () => newUser([...KEYS, 'bills:write'], await role('500000'));
  const approver = async () => newUser(['purchasing:read', 'purchasing:approve', 'cost:read'], await role());

  // A supplier (or, with `kinds`, another party) and an item with a GST rate of its own from the test's day.
  async function setup(kinds: string[] = ['supplier'], o: { supplier?: 'composition' | 'unregistered'; unrated?: boolean } = {}) {
    return run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: supplierId } = await addParty(ctx, { name: `Supplier ${tag()}`, kinds: kinds as never, gstin: o.supplier === 'unregistered' ? null : gstin(), pan: null,
        composition: o.supplier === 'composition', stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8507${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      if (o.unrated !== true) await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `P-${tag()}`, name: 'Battery pack', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('50000') });
      return { supplierId, itemId };
    });
  }
  const draft = (at: { supplierId: string; itemId: string }, as: Principal, qty = '2', rate?: string) => run((ctx) => addOrder(ctx, {
    supplierId: at.supplierId, businessDate: DATE, expectedBy: null, notes: null, lines: [line(at.itemId, qty, rate)] }), as);
  const change = (id: string, at: { supplierId: string; itemId: string }, as: Principal, qty: string, over: { supplierId?: string; businessDate?: string } = {}) =>
    run((ctx) => changeOrder(ctx, { id, supplierId: over.supplierId ?? at.supplierId, businessDate: over.businessDate ?? DATE, expectedBy: null,
      notes: null, lines: [line(at.itemId, qty)] }), as);
  const approve = (request: { approvalId: string | null; versionHash: string | null }, as: Principal) => run((ctx) => decideApproval(ctx,
    orderApproval, request.approvalId ?? '', { decision: 'approve', versionHash: request.versionHash ?? '' }), as);

  it('keeps its statuses and transitions in step with the database', async () => {
    const { rows } = await su.query<{ f: string; t: string }>(
      "select from_status f, to_status t from radcore.state_transitions where document_table = 'purchase_orders' order by 1, 2");
    expect(rows.map((r) => [r.f, r.t])).toEqual([...(STATE_TRANSITIONS['purchase_orders'] ?? [])].map(([f, t]) => [f, t]).sort());
    const { rows: [ck] } = await su.query<{ def: string }>("select pg_get_constraintdef(oid) def from pg_constraint where conname = 'ck_purchase_orders_status'");
    for (const s of PURCHASE_ORDER_STATUSES) expect(ck?.def).toContain(`'${s}'`);
  });

  it('places a PO within its placer’s limit at once, numbered PO, with its tax stored', async () => {
    const at = await setup();
    const maker = await placer('500000');
    const { id } = await draft(at, maker);
    const placed = await run((ctx) => placeOrder(ctx, { id }), maker);
    expect([placed.status, placed.approvalId]).toEqual(['placed', null]);
    expect(placed.number).toMatch(/^PO\/\d{2}-\d{2}\/\d{5}$/);
    const o = await run((ctx) => getOrderById(ctx, { id }), maker);
    expect([o.status, o.total, o.amounts.taxable, o.approvedTotal, o.awaitingApproval]).toEqual(['placed', '105000.00', '100000.00', null, false]);
    expect(o.lines.map((l) => [l.qty, l.received, l.amounts.lineTotal, l.name])).toEqual([['2.000', '0.000', '105000.00', 'Battery pack']]);
    expect(await code(run((ctx) => placeOrder(ctx, { id }), maker))).toBe('wrong_status');
  });

  // D-001: an overseas supplier's order is in its currency; amounts and the limit are rupees.
  it('keeps an overseas supplier’s order in its currency and judges it in rupees', async () => {
    const at = await setup();
    const { id: abroad } = await run((ctx) => addParty(ctx, { name: `Cells abroad ${tag()}`, kinds: ['supplier'], gstin: null, pan: null,
      composition: false, overseas: true, stateCode: '96', country: 'China', currency: 'USD', phone: null, email: null, addressLine1: null,
      addressLine2: null, city: null, pincode: null }));
    const order = (supplierId: string, o: { currency?: string; fxRate?: string }) => run((ctx) => addOrder(ctx, { supplierId,
      businessDate: DATE, expectedBy: null, notes: null, ...o,
      lines: [{ itemId: at.itemId, qty: quantityString().parse('2'), rate: unitPriceString().parse('100') }] }), maker);
    const maker = await placer('16699.99');
    expect(await code(order(abroad, {}))).toBe('currency_needed');
    expect(await code(order(at.supplierId, { currency: 'USD', fxRate: '83.5' }))).toBe('currency_not_taken');
    expect(await code(order(abroad, { currency: 'EUR', fxRate: '90' }))).toBe('currency_not_taken');
    const { id } = await order(abroad, { currency: 'USD', fxRate: '83.5' });
    const o = await run((ctx) => getOrderById(ctx, { id }), maker);
    expect([o.currency, o.fxRate, o.lines[0]?.foreignRate, o.lines[0]?.rate, o.amounts.total]).toEqual(
      ['USD', '83.50000000', '100.000000', '8350.000000', '16700.00']);
    // 200 US dollars is 16,700.00: past the limit, so it waits.
    expect((await run((ctx) => placeOrder(ctx, { id }), maker)).status).toBe('pending_approval');
    // The supplier's copy is in dollars only: no rupee figure and no rate of exchange.
    const buyer = await placer('500000');
    const placed = await run((ctx) => addOrder(ctx, { supplierId: abroad, businessDate: DATE, expectedBy: null, notes: null,
      currency: 'USD', fxRate: '83.5', lines: [{ itemId: at.itemId, qty: quantityString().parse('2'), rate: unitPriceString().parse('100') }] }), buyer);
    await run((ctx) => placeOrder(ctx, { id: placed.id }), buyer);
    const page = JSON.stringify(purchaseOrderPrint.layout(await run((ctx) => purchaseOrderPrint.read(ctx, placed.id), buyer), 'a4'));
    for (const there of ['USD 100.00', 'USD 200.00', 'China']) expect(page).toContain(there);
    for (const never of ['₹', '16,700', '8,350', '83.5', 'GST ']) expect(page).not.toContain(never);
    const roll = JSON.stringify(purchaseOrderPrint.layout(await run((ctx) => purchaseOrderPrint.read(ctx, placed.id), buyer), 'thermal80'));
    expect(roll).toContain('2 NOS × USD 100.00');
    // Placed, its currency and rate stay (fixed_once_placed).
    const storekeeper = await newUser([...KEYS, 'inward:write', 'inward:qc'], await role());
    // Someone else checks the goods than the one who recorded them.
    const checker = await newUser([...KEYS, 'inward:write', 'inward:qc'], await role());
    const places = await run(async (ctx) => ({ stores: (await addPlace(ctx, { code: `S${tag()}`, name: `Stores ${tag()}`, kind: 'stores' })).id,
      rejects: (await addPlace(ctx, { code: `R${tag()}`, name: `Rejected ${tag()}`, kind: 'rejected' })).id }));
    const orderLineId = (await run((ctx) => getOrderById(ctx, { id: placed.id }), buyer)).lines[0]?.id ?? '';
    const { id: receiptId } = await run((ctx) => addReceipt(ctx, { orderId: placed.id, businessDate: DATE, locationId: places.stores,
      rejectsLocationId: places.rejects, supplierRef: null, notes: null, lines: [{ orderLineId, received: quantityString().parse('1') }] }), storekeeper);
    const lineId = (await run((ctx) => getReceiptById(ctx, { id: receiptId }), storekeeper)).lines[0]?.id ?? '';
    await run((ctx) => postReceipt(ctx, { id: receiptId, lines: [{ lineId, batches: [{ batchNo: null, accepted: quantityString().parse('1'),
      rejected: quantityString().parse('0') }], rejectReason: null, serials: [] }] }), checker);
    const again = (fxRate: string) => run((ctx) => changeOrder(ctx, { id: placed.id, supplierId: abroad, businessDate: DATE, expectedBy: null,
      notes: null, currency: 'USD', fxRate, lines: [{ itemId: at.itemId, qty: quantityString().parse('2'), rate: unitPriceString().parse('100') }] }), buyer);
    expect(await code(again('80'))).toBe('fixed_once_placed');
    expect(await code(again('83.500'))).toBe('ok');
    const bills = await importer();
    // D-001 slice 3: the receipt goes in a shipment, its duty shared by value; freight waits for a weight.
    const shipment = { businessDate: DATE, reference: `BL-${tag()}`, notes: null, receiptIds: [receiptId],
      costs: [{ kind: 'freight' as const, amount: moneyString().parse('100.00'), note: null }, { kind: 'duty' as const, amount: moneyString().parse('50.00'), note: null }] };
    const { id: shipmentId } = await run((ctx) => addShipment(ctx, shipment), bills);
    const split = await run((ctx) => getShipmentById(ctx, { id: shipmentId }), bills);
    expect(split.lines).toMatchObject([{ value: '8350.00', others: '50.00', freight: null, each: null }]);
    expect(split.withoutWeight).toHaveLength(1);
    expect(await code(run((ctx) => addShipment(ctx, shipment), bills))).toBe('receipt_in_shipment');
    // With no freight, the missing weight holds nothing back.
    const { version } = await run((ctx) => getShipmentById(ctx, { id: shipmentId }), bills);
    const saved = await run((ctx) => changeShipment(ctx, { ...shipment, id: shipmentId, version, costs: shipment.costs.slice(1) }), bills);
    // A save from the read before that one is refused (D-086); the one it answers goes through.
    expect(await code(run((ctx) => changeShipment(ctx, { ...shipment, id: shipmentId, version }), bills))).toBe('version_changed');
    await run((ctx) => changeShipment(ctx, { ...shipment, id: shipmentId, version: saved.version, costs: shipment.costs.slice(1) }), bills);
    expect(await run((ctx) => getShipmentById(ctx, { id: shipmentId }), bills))
      .toMatchObject({ lines: [{ freight: '0.00', others: '50.00', each: '8400.00' }], withoutWeight: [] });
    // The party keeps its country and currency, and loses them when unticked as overseas.
    const where = async () => { const p = await run((ctx) => getPartyById(ctx, { id: abroad })); return [p.country, p.currency]; };
    expect(await where()).toEqual(['China', 'USD']);
    await run((ctx) => changeParty(ctx, { id: abroad, country: 'Japan', currency: 'JPY' }));
    expect(await where()).toEqual(['Japan', 'JPY']);
    await run((ctx) => changeParty(ctx, { id: abroad, overseas: false, stateCode: '27' }));
    expect(await where()).toEqual([null, null]);
    // A placed order is still changed after its supplier is no longer overseas.
    expect(await code(again('83.5'))).toBe('ok');
  });

  it('shares a cost to the paisa, so the shares add up to it', () => {
    expect(shareOut(dec('100'), [dec('1'), dec('1'), dec('1')]).map((x) => x.toFixed(2))).toEqual(['33.33', '33.34', '33.33']);
  });

  it('shares freight by weight and duty by value, drops a cancelled receipt and deletes a draft shipment (D-001)', async () => {
    const [a, b] = [await setup(), await setup()];
    for (const [id, kg] of [[a.itemId, '1'], [b.itemId, '3']]) {
      await su.query("with p as (select set_config('app.principal', 'system:test', true)) update radcore.items set weight_kg = $2 from p where id = $1", [id, kg]);
    }
    const { id: abroad } = await run((ctx) => addParty(ctx, { name: `Cells abroad ${tag()}`, kinds: ['supplier'], gstin: null, pan: null,
      composition: false, overseas: true, stateCode: '96', country: 'China', currency: 'USD', phone: null, email: null, addressLine1: null,
      addressLine2: null, city: null, pincode: null }));
    const buyer = await importer();
    const { id: orderId } = await run((ctx) => addOrder(ctx, { supplierId: abroad, businessDate: DATE, expectedBy: null, notes: null, currency: 'USD',
      fxRate: '83.5', lines: [line(a.itemId, '1', '300'), line(b.itemId, '1', '100')] }), buyer);
    await run((ctx) => placeOrder(ctx, { id: orderId }), buyer);
    const storekeeper = await newUser([...KEYS, 'inward:write', 'inward:qc'], await role());
    const checker = await newUser([...KEYS, 'inward:write', 'inward:qc'], await role());
    const places = await run(async (ctx) => ({ stores: (await addPlace(ctx, { code: `S${tag()}`, name: `Stores ${tag()}`, kind: 'stores' })).id,
      rejects: (await addPlace(ctx, { code: `R${tag()}`, name: `Rejected ${tag()}`, kind: 'rejected' })).id }));
    const ordered = (await run((ctx) => getOrderById(ctx, { id: orderId }), buyer)).lines;
    const { id: receiptId } = await run((ctx) => addReceipt(ctx, { orderId, businessDate: DATE, locationId: places.stores, rejectsLocationId: places.rejects,
      supplierRef: null, notes: null, lines: ordered.map((l) => ({ orderLineId: l.id, received: quantityString().parse('1') })) }), storekeeper);
    const arrived = (await run((ctx) => getReceiptById(ctx, { id: receiptId }), storekeeper)).lines;
    await run((ctx) => postReceipt(ctx, { id: receiptId, lines: arrived.map((l) => ({ lineId: l.id, batches: [{ batchNo: null,
      accepted: quantityString().parse('1'), rejected: quantityString().parse('0') }], rejectReason: null, serials: [] })) }), checker);
    const shipment = { businessDate: DATE, reference: `BL-${tag()}`, notes: null, receiptIds: [receiptId],
      costs: [{ kind: 'freight' as const, amount: moneyString().parse('100.00'), note: null }, { kind: 'duty' as const, amount: moneyString().parse('50.00'), note: null }] };
    const { id } = await run((ctx) => addShipment(ctx, shipment), buyer);
    const read = () => run((ctx) => getShipmentById(ctx, { id }), buyer);
    expect((await read()).lines).toMatchObject([{ freight: '25.00', others: '37.50' }, { freight: '75.00', others: '12.50' }]);
    await run((ctx) => cancelReceiptNow(ctx, { id: receiptId, businessDate: DATE, reason: 'Entered in error' }), checker);
    expect((await read()).lines).toEqual([]);
    expect(await code(run((ctx) => changeShipment(ctx, { ...shipment, id }), buyer))).toBe('receipt_cancelled');
    await run((ctx) => dropShipment(ctx, { id }), buyer);
    expect(await code(read())).toBe('not_found');
  });

  // D-001: what is approved is the dollars as much as the rupees.
  it('refuses an approval once a foreign order’s amounts change under the same rupees', async () => {
    const at = await setup();
    const { id: abroad } = await run((ctx) => addParty(ctx, { name: `Cells abroad ${tag()}`, kinds: ['supplier'], gstin: null, pan: null,
      composition: false, overseas: true, stateCode: '96', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null }));
    const maker = await placer('0');
    const order = (rate: string, fxRate: string) => ({ supplierId: abroad, businessDate: DATE, expectedBy: null, notes: null,
      currency: 'USD', fxRate, lines: [{ itemId: at.itemId, qty: quantityString().parse('1'), rate: unitPriceString().parse(rate) }] });
    const { id } = await run((ctx) => addOrder(ctx, order('100', '83.5')), maker);
    // The approver is in the role before the request: a newer one is refused for that instead.
    const checker = await approver();
    const asked = await run((ctx) => placeOrder(ctx, { id }), maker);
    await run((ctx) => changeOrder(ctx, { id, ...order('1000', '8.35') }), maker);
    expect(await code(approve(asked, checker))).toBe('version_changed');
  });

  // RAD-267: a supplier that can't charge GST has its order at the goods' own value, on the draft, against the placer's
  // limit and once placed; a regular one's 105,000.00 (above) is over that limit. With no rate to look up, its item needs none.
  it('works out a composition or unregistered supplier’s PO at 0% GST', async () => {
    for (const supplier of ['composition', 'unregistered'] as const) {
      const at = await setup(['supplier'], { supplier });
      const maker = await placer('100000.01');
      const { id } = await draft(at, maker);
      const read = () => run((ctx) => getOrderById(ctx, { id }), maker);
      expect([(await read()).amounts.total, (await read()).amounts.taxable]).toEqual(['100000.00', '100000.00']);
      expect((await run((ctx) => placeOrder(ctx, { id }), maker)).status).toBe('placed');
      expect([(await read()).total, (await read()).amounts.cgst]).toEqual(['100000.00', '0.00']);
    }
    const maker = await placer('500000');
    const free = await setup(['supplier'], { supplier: 'unregistered', unrated: true });
    const { id } = await draft(free, maker);
    expect((await run((ctx) => placeOrder(ctx, { id }), maker)).status).toBe('placed');
    const taxed = await setup(['supplier'], { unrated: true });
    const refused = await draft(taxed, maker);
    expect(await code(run((ctx) => placeOrder(ctx, { id: refused.id }), maker))).toBe('no_gst_rate');
  });

  it('sends a PO above its placer’s limit for someone else’s approval under purchasing:approve, which places it', async () => {
    const at = await setup();
    const maker = await placer('100000');
    const checker = await approver();
    const { id } = await draft(at, maker);
    const asked = await run((ctx) => placeOrder(ctx, { id }), maker);
    expect([asked.status, asked.number]).toEqual(['pending_approval', null]);
    expect((await run((ctx) => getOrderById(ctx, { id }), maker)).awaitingApproval).toBe(true);
    // Its maker can't approve their own, even holding the key.
    const both = await newUser([...KEYS, 'purchasing:approve'], await role('100000'));
    const { id: own } = await draft(at, both);
    const ownAsk = await run((ctx) => placeOrder(ctx, { id: own }), both);
    expect(await code(approve(ownAsk, both))).toBe('own_request');
    await approve(asked, checker);
    const o = await run((ctx) => getOrderById(ctx, { id }), maker);
    expect([o.status, o.approvedTotal, o.awaitingApproval]).toEqual(['placed', '105000.00', false]);
    expect(o.number).toMatch(/^PO\//);
  });

  // e2e-3 on #723: a refused order read as a plain draft, with no sign why. The read carries the latest request's refusal, only while it is the latest.
  it('tells the buyer a draft’s latest request was turned down, with the reason and when, until a new request is made', async () => {
    const at = await setup();
    const maker = await placer('100000');
    const checker = await approver();
    const { id } = await draft(at, maker);
    const none = await run((ctx) => getOrderById(ctx, { id }), maker);
    const asked = await run((ctx) => placeOrder(ctx, { id }), maker);
    expect([none.rejection, (await run((ctx) => getOrderById(ctx, { id }), maker)).rejection]).toEqual([null, null]);
    await run((ctx) => decideApproval(ctx, orderApproval, asked.approvalId ?? '', { decision: 'reject', reason: 'Price is past the quote' }), checker);
    const refused = await run((ctx) => getOrderById(ctx, { id }), maker);
    expect([refused.status, refused.awaitingApproval, refused.rejection?.reason, typeof refused.rejection?.at]).toEqual(['draft', false, 'Price is past the quote', 'string']);
    expect((await run((ctx) => placeOrder(ctx, { id }), maker)).status).toBe('pending_approval');
    expect((await run((ctx) => getOrderById(ctx, { id }), maker)).rejection).toBeNull();
  });

  // auditor-4 on #723: a reader whose purchasing:read covers only their own sees only their own receipts' lines in toBill.
  it('lists in toBill only the receipts the reader may see: their own under own scope, both for someone who reads all', async () => {
    const at = await setup();
    const roleKey = await role('500000');
    const perms = [...KEYS, 'inward:write', 'inward:qc'];
    const mine: Principal = { ...(await newUser(perms, roleKey) as Extract<Principal, { kind: 'user' }>), ownScope: ['purchasing:read'] };
    const theirs = await newUser(perms, roleKey);
    const { id } = await draft(at, mine, '4');
    await run((ctx) => placeOrder(ctx, { id }), mine);
    const places = await run(async (ctx) => ({ stores: (await addPlace(ctx, { code: `S${tag()}`, name: `Stores ${tag()}`, kind: 'stores' })).id,
      rejects: (await addPlace(ctx, { code: `R${tag()}`, name: `Rejected ${tag()}`, kind: 'rejected' })).id }));
    const orderLineId = (await run((ctx) => getOrderById(ctx, { id }), mine)).lines[0]?.id ?? '';
    // Each person receives, and posts, 2 of the 4.
    const arrive = async (as: Principal) => {
      const { id: receiptId } = await run((ctx) => addReceipt(ctx, { orderId: id, businessDate: DATE, locationId: places.stores, rejectsLocationId: places.rejects,
        supplierRef: null, notes: null, lines: [{ orderLineId, received: quantityString().parse('2') }] }), as);
      const lineId = (await run((ctx) => getReceiptById(ctx, { id: receiptId }), as)).lines[0]?.id ?? '';
      await run((ctx) => postReceipt(checker(ctx), { id: receiptId, lines: [{ lineId, batches: [{ batchNo: null, accepted: quantityString().parse('2'),
        rejected: quantityString().parse('0') }], rejectReason: null, serials: [] }] }), as);
      return receiptId;
    };
    const own = await arrive(mine);
    const other = await arrive(theirs);
    const left = async (as: Principal) => (await run((ctx) => getOrderById(ctx, { id }), as)).lines[0]?.toBill.map((b) => b.receiptId).toSorted();
    expect(await left(mine)).toEqual([own]);
    expect(await left(staff)).toEqual([own, other].toSorted());
  });

  it('asks for approval from the limit itself: a PO of exactly it waits, a paisa under doesn’t, nor a raise to it', async () => {
    const at = await setup();
    const status = async (limit: string | undefined, qty = '2', rate?: string) => {
      const maker = await placer(limit);
      const { id } = await draft(at, maker, qty, rate);
      return { id, maker, status: (await run((ctx) => placeOrder(ctx, { id }), maker)).status };
    };
    expect((await status('105000')).status).toBe('pending_approval');
    expect((await status('105000.01')).status).toBe('placed');
    const { id, maker } = await status('157500');
    expect(await code(change(id, at, maker, '3'))).toBe('over_approved');
    // A role with no limit of its own: 5,000.00 (Sarthak, 1 Jan), so 2,625.00 places and 5,250.00 waits.
    expect([(await status(undefined, '1', '2500')).status, (await status(undefined, '2', '2500')).status]).toEqual(['placed', 'pending_approval']);
  });

  it('sends a PO for approval when its placer’s role has no limit and it is past the default 5,000.00', async () => {
    const at = await setup();
    const maker = await placer();
    const { id } = await draft(at, maker, '1');
    expect((await run((ctx) => placeOrder(ctx, { id }), maker)).status).toBe('pending_approval');
  });

  it('judges a PO against its placer’s limit, and has it approved, the same with sections and notes as without (RAD-228)', async () => {
    const at = await setup();
    const maker = await placer('100000');
    const checker = await approver();
    const texts = [{ afterLine: 0, kind: 'section' as const, text: 'Batch 1' }, { afterLine: 1, kind: 'note' as const, text: 'Deliver to gate 2' }];
    const asked = await Promise.all([true, false].map(async (withTexts) => {
      const { id } = await run((ctx) => addOrder(ctx, { supplierId: at.supplierId, businessDate: DATE, expectedBy: null, notes: null,
        lines: [line(at.itemId, '2')], ...(withTexts ? { texts } : {}) }), maker);
      const request = await run((ctx) => placeOrder(ctx, { id }), maker);
      await approve(request, checker);
      const o = await run((ctx) => getOrderById(ctx, { id }), maker);
      return [request.status, o.status, o.approvedTotal, o.total, o.awaitingApproval];
    }));
    expect(asked[0]).toEqual(asked[1]);
    expect(asked[0]).toEqual(['pending_approval', 'placed', '105000.00', '105000.00', false]);
  });

  it('keeps a PO’s sections and notes in their places, through placing and a change, and they change no amount (RAD-228)', async () => {
    const at = await setup();
    const maker = await placer('500000');
    const texts = [{ afterLine: 0, kind: 'section' as const, text: 'Batch <b>1</b> & more' }, { afterLine: 1, kind: 'note' as const, text: 'Deliver to gate 2' }];
    const make = (withTexts: boolean) => run((ctx) => addOrder(ctx, { supplierId: at.supplierId, businessDate: DATE, expectedBy: null, notes: null,
      lines: [line(at.itemId, '2')], ...(withTexts ? { texts } : {}) }), maker);
    const [a, b] = [await make(true), await make(false)];
    await run((ctx) => placeOrder(ctx, { id: a.id }), maker);
    await run((ctx) => placeOrder(ctx, { id: b.id }), maker);
    const [x, y] = [await run((ctx) => getOrderById(ctx, { id: a.id }), maker), await run((ctx) => getOrderById(ctx, { id: b.id }), maker)];
    expect(x.texts).toEqual(texts);
    expect(y.texts).toEqual([]);
    expect([x.total, x.amounts.taxable, x.lines.map((l) => l.amounts.lineTotal)]).toEqual([y.total, y.amounts.taxable, y.lines.map((l) => l.amounts.lineTotal)]);
    // A placed PO's change rewrites them with its lines; one past the last line, or a long section, is refused.
    const changeTexts = (t: typeof texts) => run((ctx) => changeOrder(ctx, { id: a.id, supplierId: at.supplierId, businessDate: DATE, expectedBy: null,
      notes: null, lines: [line(at.itemId, '2')], texts: t }), maker);
    await changeTexts([{ afterLine: 1, kind: 'note', text: 'Only this' }]);
    expect((await run((ctx) => getOrderById(ctx, { id: a.id }), maker)).texts).toEqual([{ afterLine: 1, kind: 'note', text: 'Only this' }]);
    // A change that sends none leaves them; an empty list removes them.
    await run((ctx) => changeOrder(ctx, { id: a.id, supplierId: at.supplierId, businessDate: DATE, expectedBy: null, notes: null, lines: [line(at.itemId, '2')] }), maker);
    expect((await run((ctx) => getOrderById(ctx, { id: a.id }), maker)).texts).toHaveLength(1);
    expect(await code(changeTexts([{ afterLine: 2, kind: 'note', text: 'Nowhere' }]))).toBe('invalid_input');
    expect(await code(changeTexts([{ afterLine: 0, kind: 'section', text: 'x'.repeat(101) }]))).toBe('invalid_input');
    expect((await run((ctx) => getOrderById(ctx, { id: a.id }), maker)).texts).toHaveLength(1);
    // A closed PO is not changed, texts included.
    await run((ctx) => closeOrder(ctx, { id: a.id, reason: 'Done' }), maker);
    expect(await code(changeTexts([]))).toBe('wrong_status');
    expect((await run((ctx) => getOrderById(ctx, { id: a.id }), maker)).texts).toHaveLength(1);
  });

  it('refuses raising an approved PO past its approved total, keeping its lines, and saves a lowered one', async () => {
    const at = await setup();
    const maker = await placer('100000');
    const checker = await approver();
    const { id } = await draft(at, maker);
    await approve(await run((ctx) => placeOrder(ctx, { id }), maker), checker);
    expect(await code(change(id, at, maker, '3'))).toBe('over_approved');
    expect((await run((ctx) => getOrderById(ctx, { id }), maker)).lines.map((l) => l.qty)).toEqual(['2.000']);
    await change(id, at, maker, '1');
    const o = await run((ctx) => getOrderById(ctx, { id }), maker);
    expect([o.status, o.total, o.lines.map((l) => l.qty)]).toEqual(['placed', '52500.00', ['1.000']]);
    // Back up to what was approved is within it, though above the placer's own limit.
    await change(id, at, maker, '2');
    expect((await run((ctx) => getOrderById(ctx, { id }), maker)).total).toBe('105000.00');
  });

  it('bounds an approved PO’s raise by the placer’s limit where it’s higher than what was approved (the architect on RAD-136)', async () => {
    const at = await setup();
    const limited = await role('100000');
    const maker = await newUser(KEYS, limited);
    const checker = await approver();
    const { id } = await draft(at, maker);
    await approve(await run((ctx) => placeOrder(ctx, { id }), maker), checker);
    // Approved at 1,05,000.00; the placer's limit is then raised to 2,00,000.00, so 1,57,500.00 saves and 2,10,000.00 doesn't.
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.purchase_order_limits set max_total = 200000 from p where role = $1`, [limited]);
    await change(id, at, maker, '3');
    expect((await run((ctx) => getOrderById(ctx, { id }), maker)).total).toBe('157500.00');
    expect(await code(change(id, at, maker, '4'))).toBe('over_approved');
  });

  it('refuses raising a PO placed without approval past its placer’s limit', async () => {
    const at = await setup();
    const maker = await placer('200000');
    const { id } = await draft(at, maker);
    await run((ctx) => placeOrder(ctx, { id }), maker);
    await change(id, at, maker, '3');
    expect(await code(change(id, at, maker, '4'))).toBe('over_approved');
    // An editor with a higher limit of their own may raise it within that (the architect on RAD-136, 18:05).
    const editor = await placer('1000000');
    await change(id, at, editor, '4');
    expect((await run((ctx) => getOrderById(ctx, { id }), editor)).total).toBe('210000.00');
  });

  it('judges a raise by the editor’s limit: a lower-limit editor can’t raise a higher-limit placer’s PO past their own', async () => {
    const at = await setup();
    const manager = await placer('500000');
    const clerk = await placer('120000');
    const { id } = await draft(at, manager);
    expect((await run((ctx) => placeOrder(ctx, { id }), manager)).status).toBe('placed');
    // No approval covers it, so the clerk's 1,20,000.00 bounds it: 1,57,500.00 is refused, and within it, it saves.
    expect(await code(change(id, at, clerk, '3'))).toBe('over_approved');
    await change(id, at, clerk, '2');
    expect((await run((ctx) => getOrderById(ctx, { id }), clerk)).total).toBe('105000.00');
  });

  it('keeps a placed PO’s supplier and date (fixed_once_placed), and refuses one we don’t buy from', async () => {
    const at = await setup();
    const other = await setup();
    const customer = await setup(['customer']);
    const maker = await placer('500000');
    expect(await code(draft(customer, maker))).toBe('not_a_supplier');
    const { id } = await draft(at, maker);
    // A draft changes its supplier freely.
    await change(id, at, maker, '2', { supplierId: other.supplierId });
    await change(id, at, maker, '2', { supplierId: at.supplierId });
    await run((ctx) => placeOrder(ctx, { id }), maker);
    expect(await code(change(id, at, maker, '2', { supplierId: other.supplierId }))).toBe('fixed_once_placed');
    expect(await code(change(id, at, maker, '2', { businessDate: '2026-11-14' }))).toBe('fixed_once_placed');
  });

  it('refuses a switched-off item, and places only while the item is still on', async () => {
    const at = await setup();
    const maker = await placer('500000');
    const { id } = await draft(at, maker);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.items set active = false from p
      where id = $1`, [at.itemId]);
    expect(await code(draft(at, maker))).toBe('item_inactive');
    expect(await code(run((ctx) => placeOrder(ctx, { id }), maker))).toBe('item_inactive');
  });

  // The architect on RAD-136 (18:05): approving takes the period's locks before the engine locks the PO (lockFirst), so
  // a decision waiting behind a period-lock move holds no PO row a receipt of it might want: ADR-006 §1's order.
  it('takes the period’s locks before the PO’s when a decision waits behind a period-lock move', async () => {
    const at = await setup();
    const maker = await placer();
    const checker = await approver();
    const { id } = await draft(at, maker);
    const asked = await run((ctx) => placeOrder(ctx, { id }), maker);
    const mover = new pg.Client({ connectionString: superUrl });
    await mover.connect();
    try {
      await mover.query('begin');
      await mover.query('select id from radcore.company for update');
      const pid = (await mover.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid ?? 0;
      const deciding = approve(asked, checker);
      // A row lock's wait shows as one on its holder, so: someone blocked by the mover.
      const waiting = async () => (await su.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity
        where $1 = any(pg_blocking_pids(pid))`, [pid])).rows[0]?.n ?? 0;
      while ((await waiting()) === 0);
      // The decision waits on the period, holding no lock on the PO yet.
      const free = await su.query('select id from radcore.purchase_orders where id = $1 for update nowait', [id]);
      expect(free.rowCount).toBe(1);
      await mover.query('commit');
      await deciding;
    } finally {
      await mover.end();
    }
    expect((await run((ctx) => getOrderById(ctx, { id }), maker)).status).toBe('placed');
  });

  it('closes a pending draft’s request as superseded when the draft is deleted', async () => {
    const at = await setup();
    const maker = await placer();
    const checker = await approver();
    const { id } = await draft(at, maker);
    const asked = await run((ctx) => placeOrder(ctx, { id }), maker);
    await run((ctx) => dropOrder(ctx, { id }), maker);
    expect(await code(approve(asked, checker))).toBe('not_pending');
    expect((await su.query<{ status: string }>('select status from radcore.approvals where id = $1', [asked.approvalId])).rows[0]?.status)
      .toBe('superseded');
  });

  it('closes a placed PO short and cancels one, each with its reason; a placed one isn’t deleted', async () => {
    const at = await setup();
    const maker = await placer('500000');
    const { id: closing } = await draft(at, maker);
    const { id: cancelling } = await draft(at, maker);
    expect(await code(run((ctx) => closeOrder(ctx, { id: closing, reason: 'Supplier out of stock' }), maker))).toBe('wrong_status');
    await run((ctx) => placeOrder(ctx, { id: closing }), maker);
    expect(await code(run((ctx) => dropOrder(ctx, { id: closing }), maker))).toBe('wrong_status');
    await run((ctx) => closeOrder(ctx, { id: closing, reason: 'Supplier out of stock' }), maker);
    await run((ctx) => cancelOrder(ctx, { id: cancelling, reason: 'Ordered twice' }), maker);
    const [c, x] = [await run((ctx) => getOrderById(ctx, { id: closing }), maker), await run((ctx) => getOrderById(ctx, { id: cancelling }), maker)];
    expect([[c.status, c.closedReason], [x.status, x.closedReason, x.number]]).toEqual([['closed', 'Supplier out of stock'], ['cancelled', 'Ordered twice', null]]);
    expect(await code(change(closing, at, maker, '1'))).toBe('wrong_status');
  });

  it('lists only a person’s own POs where that’s their scope, newest first', async () => {
    const at = await setup();
    const mine = { ...(await placer('500000')), ownScope: ['purchasing:read', 'purchasing:write'] } as Principal;
    const { id: theirs } = await draft(at, mine);
    const { id: staffs } = await draft(at, staff);
    const ids = async (as: Principal) => (await run((ctx) => listOrdersPage(ctx, { filter: { supplierId: at.supplierId }, limit: 50 }), as))
      .items.map((o) => o.id);
    expect(await ids(mine)).toEqual([theirs]);
    expect(await ids(staff)).toEqual([staffs, theirs]);
    expect(await code(run((ctx) => getOrderById(ctx, { id: staffs }), mine))).toBe('not_found');
    // Home's count (RAD-194) is the list's placed rows in the same scope: theirs once placed, never the staff's.
    await run((ctx) => placeOrder(ctx, { id: staffs }));
    expect(await run((ctx) => purchasingCounts(ctx), mine)).toEqual({ ordersPlaced: 0, billsDraft: 0 });
    await run((ctx) => placeOrder(ctx, { id: theirs }), mine);
    expect(await run((ctx) => purchasingCounts(ctx), mine)).toEqual({ ordersPlaced: 1, billsDraft: 0 });
    // A second placer's PO, so the unscoped reader's count has two placed rows of this test's own, however the files are ordered (RAD-49).
    const other = await placer('500000');
    const { id: third } = await draft(at, other);
    await run((ctx) => placeOrder(ctx, { id: third }), other);
    // It is the list it opens (?status=placed), for each reader; and a person without the key is refused as the list does.
    const placed = async (as: Principal) => (await run((ctx) => listOrdersPage(ctx, { filter: { status: 'placed' }, limit: 100 }), as)).items.length;
    expect([await placed(mine), (await run((ctx) => purchasingCounts(ctx))).ordersPlaced >= 2]).toEqual([1, true]);
    expect(await code(run((ctx) => purchasingCounts(ctx), { kind: 'user', userId: randomUUID(), permissions: ['session:read'] }))).toBe('forbidden');
  });

  it('sets a role’s limit and clears it, and refuses a role that doesn’t exist', async () => {
    const key = await role();
    const setter: Principal = { kind: 'user', userId: randomUUID(), permissions: ['purchasing:read', 'purchasing:approve'] };
    await run((ctx) => setOrderLimit(ctx, { role: key, maxTotal: moneyString().parse('250000'), reason: 'Test' }), setter);
    const has = async () => (await run((ctx) => listOrderLimits(ctx), setter)).roles.find((r) => r.role === key)?.maxTotal ?? null;
    expect(await has()).toBe('250000.00');
    await run((ctx) => setOrderLimit(ctx, { role: key, maxTotal: null, reason: 'Test' }), setter);
    expect(await has()).toBeNull();
    expect(await code(run((ctx) => setOrderLimit(ctx, { role: 't_nosuchrole', maxTotal: moneyString().parse('1'), reason: 'Test' }), setter)))
      .toBe('unknown_role');
  });
});
