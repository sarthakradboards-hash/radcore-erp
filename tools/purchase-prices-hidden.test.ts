// RAD-232 (ADR-008 §13, ADR-001 §7a) on a real PostgreSQL, as the runtime login: purchase prices are costs. A person with
// purchasing:read, inward:write and inward:qc but no cost:read orders nothing, approves nothing and prints nothing, sees
// no rate, value, tax or total, and still receives, inspects and posts a receipt by quantity alone.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear } from '@radcore/lib-accounts';
import { gstinCheckChar, percentString, quantityString, requestFor, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, decideApproval, loadConfig, showApproval, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addOrder, addReceipt, changeOrder, getOrderById, getReceiptById, orderApproval, placeOrder, postReceipt, purchaseOrderPrint, supplierReturnPrint,
} from '@radcore/lib-purchasing';
import { getGoodsReceipt, getPurchaseOrder, listPurchaseOrderLimits, listPurchaseOrders } from '@radcore/lib-purchasing/contract';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import purchasingRoutes from '../apps/api/src/routes/purchasing.ts';
import { listAuditTrailPage } from '../packages/lib-platform/src/audit-trail.ts';
import { checker } from './second-person.ts';

// A GSTIN belongs to one party and the test database is shared, so the letters are random too: no counter (RC-222).
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const gstin = () => {
  const first14 = `27${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return `${first14}${gstinCheckChar(first14)}`;
};
const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const STORES = ['purchasing:read', 'inward:write', 'inward:qc', 'audit:read'];
const BUYER = [...STORES, 'purchasing:write', 'cost:read', 'parties:write', 'parties:manage', 'items:write', 'locations:write', 'gst:write'];
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const MASK = '••••••';

describe.skipIf(!url || !superUrl)('purchase prices are costs', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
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
  const person = async (permissions: string[], limit?: string): Promise<Principal> => {
    const roleKey = await role(limit);
    const { rows } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Test person', $2 from p returning id`, [`prices-${randomUUID()}@example.test`, roleKey]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions, role: roleKey };
  };

  // The supplier's GSTIN is made up: only a registered supplier charges GST.
  /** A buyer, a storekeeper without cost:read, a supplier, an item, two places and a placed order of 2 at 50,000. */
  async function setup() {
    const buyer = await person(BUYER, '100000000');
    const keeper = await person(STORES);
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: supplierId } = await addParty(ctx, { name: `Supplier ${tag()}`, kinds: ['supplier'], gstin: gstin(), pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8507${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `P-${tag()}`, name: 'Battery pack', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('50000') });
      const stores = (await addPlace(ctx, { code: `S${tag()}`, name: `Stores ${tag()}`, kind: 'stores' })).id;
      const rejects = (await addPlace(ctx, { code: `R${tag()}`, name: `Rejected ${tag()}`, kind: 'rejected' })).id;
      return { supplierId, itemId, stores, rejects };
    }, buyer);
    const lines = [{ itemId: made.itemId, qty: q('2'), rate: unitPriceString().parse('50000') }];
    const head = { supplierId: made.supplierId, businessDate: DATE, expectedBy: null, notes: null };
    const id = await run(async (ctx) => {
      const { id } = await addOrder(ctx, { ...head, lines });
      await placeOrder(ctx, { id });
      return id;
    }, buyer);
    return { ...made, buyer, keeper, id, head, lines };
  }

  const serve = async (as: Principal) => {
    const cfg = loadConfig(testSettings(), 'api');
    const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db, authenticate: async () => as, routes: purchasingRoutes }), 0, '127.0.0.1');
    const get = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin' } });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    return { get, stop: () => server.stop() };
  };

  it('masks every price on an order, its list and its receipt for a storekeeper, and shows them to a buyer', async () => {
    const at = await setup();
    const lineId = (await run((ctx) => getOrderById(ctx, { id: at.id }), at.keeper)).lines[0]?.id ?? '';
    const { id: receiptId } = await run((ctx) => addReceipt(ctx, { orderId: at.id, businessDate: DATE, locationId: at.stores, rejectsLocationId: at.rejects,
      supplierRef: 'DC-1', notes: null, lines: [{ orderLineId: lineId, received: q('2') }] }), at.keeper);
    const keeper = await serve(at.keeper);
    const buyer = await serve(at.buyer);
    try {
      const order = requestFor(getPurchaseOrder, { id: at.id }).path;
      const list = requestFor(listPurchaseOrders, { limit: 10, filter: {} } as never).path;
      const receipt = requestFor(getGoodsReceipt, { id: receiptId }).path;
      const seen = async (s: typeof keeper) => (await Promise.all([order, list, receipt].map((p) => s.get(p)))).map((r) => JSON.stringify(r.body));
      const [kOrder, kList, kReceipt] = await seen(keeper);
      for (const body of [kOrder, kList, kReceipt]) {
        expect(body).toContain(MASK);
        expect(body).not.toMatch(/105000|100000|50000|5000\.00/);
      }
      expect(kOrder).toContain('"qty":"2.000"');
      const [bOrder, , bReceipt] = await seen(buyer);
      expect(bOrder).toContain('105000.00');
      expect(bReceipt).not.toContain(MASK);
    } finally {
      await keeper.stop();
      await buyer.stop();
    }
  });

  it('lets a storekeeper receive, inspect and post by quantity alone', async () => {
    const at = await setup();
    const lineId = (await run((ctx) => getOrderById(ctx, { id: at.id }), at.keeper)).lines[0]?.id ?? '';
    const { id } = await run((ctx) => addReceipt(ctx, { orderId: at.id, businessDate: DATE, locationId: at.stores, rejectsLocationId: at.rejects,
      supplierRef: 'DC-2', notes: null, lines: [{ orderLineId: lineId, received: q('2') }] }), at.keeper);
    const rl = (await run((ctx) => getReceiptById(ctx, { id }), at.keeper)).lines[0]?.id ?? '';
    const posted = await run((ctx) => postReceipt(checker(ctx), { id, lines: [{ lineId: rl, batches: [{ batchNo: null, accepted: q('2'), rejected: q('0') }],
      rejectReason: null, serials: [] }] }), at.keeper);
    expect(posted.number).toMatch(/^GRN\//);
    // The books still hold the real value: the buyer reads it.
    expect((await run((ctx) => getReceiptById(ctx, { id }), at.buyer)).value).toBe('100000.00');
  });

  it('refuses a storekeeper who would set, change or place a price, or print an order or a return, as cost_read_needed', async () => {
    const at = await setup();
    const writer = await person([...STORES, 'purchasing:write'], '100000000');
    expect(await code(run((ctx) => addOrder(ctx, { ...at.head, lines: at.lines }), writer))).toBe('cost_read_needed');
    const { id } = await run((ctx) => addOrder(ctx, { ...at.head, lines: at.lines }), at.buyer);
    expect(await code(run((ctx) => changeOrder(ctx, { id, ...at.head, lines: at.lines }), writer))).toBe('cost_read_needed');
    expect(await code(run((ctx) => placeOrder(ctx, { id }), writer))).toBe('cost_read_needed');
    expect(await code(run((ctx) => purchaseOrderPrint.read(ctx, at.id), at.keeper))).toBe('cost_read_needed');
    expect(await code(run((ctx) => supplierReturnPrint.read(ctx, randomUUID()), at.keeper))).toBe('cost_read_needed');
    expect(await code(run((ctx) => purchaseOrderPrint.read(ctx, at.id), at.buyer))).toBe('ok');
  });

  // RAD-228: sections and notes are not prices, so they read without cost:read; changing them is a draft save, which still needs it.
  it('shows a PO’s sections and notes to a storekeeper, who still can’t change them', async () => {
    const at = await setup();
    const texts = [{ afterLine: 0, kind: 'section' as const, text: 'Batch 1' }, { afterLine: 1, kind: 'note' as const, text: 'Deliver to gate 2' }];
    const { id } = await run((ctx) => addOrder(ctx, { ...at.head, lines: at.lines, texts }), at.buyer);
    expect((await run((ctx) => getOrderById(ctx, { id }), at.keeper)).texts).toEqual(texts);
    const writer = await person([...STORES, 'purchasing:write'], '100000000');
    expect(await code(run((ctx) => changeOrder(ctx, { id, ...at.head, lines: at.lines, texts: [] }), writer))).toBe('cost_read_needed');
    expect((await run((ctx) => getOrderById(ctx, { id }), at.buyer)).texts).toEqual(texts);
  });

  it('lets only a cost reader view or decide a purchase approval', async () => {
    const at = await setup();
    const maker = await person(BUYER, '100');
    const blind = await person(['purchasing:read', 'purchasing:approve']);
    const sighted = await person(['purchasing:read', 'purchasing:approve', 'cost:read']);
    const { id } = await run((ctx) => addOrder(ctx, { ...at.head, lines: at.lines }), maker);
    const asked = await run((ctx) => placeOrder(ctx, { id }), maker);
    expect(asked.status).toBe('pending_approval');
    const approvalId = asked.approvalId ?? '';
    expect(await code(run((ctx) => showApproval(ctx, orderApproval, approvalId), blind))).toBe('cost_read_needed');
    expect(await code(run((ctx) => decideApproval(ctx, orderApproval, approvalId, { decision: 'approve', versionHash: asked.versionHash ?? '' }), blind)))
      .toBe('cost_read_needed');
    await run((ctx) => decideApproval(ctx, orderApproval, approvalId, { decision: 'approve', versionHash: asked.versionHash ?? '' }), sighted);
    expect((await run((ctx) => getOrderById(ctx, { id }), at.buyer)).status).toBe('placed');
  });

  it('shows a line’s rate in the audit trail only to someone with cost:read', async () => {
    const at = await setup();
    const lineId = (await run((ctx) => getOrderById(ctx, { id: at.id }), at.buyer)).lines[0]?.id ?? '';
    const { rows } = await pool.query<{ day: string }>("select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day");
    const day = new Date(`${rows[0]?.day ?? ''}T00:00:00Z`).getTime();
    const iso = (n: number) => new Date(day + n * 86_400_000).toISOString().slice(0, 10);
    const trail = async (as: Principal) => JSON.stringify(await runInTransaction(db, { readOnly: true, isolation: 'read committed' }, as, randomUUID(),
      (ctx) => listAuditTrailPage(ctx, { filter: { occurred: { from: iso(-1), to: iso(1) }, tableName: 'purchase_order_lines', recordId: lineId }, limit: 10 })));
    const [blind, sighted] = [await trail(at.keeper), await trail({ ...at.keeper, permissions: [...STORES, 'cost:read'] })];
    expect(blind).toContain(MASK);
    expect(blind).not.toContain('50000');
    expect(sighted).toContain('50000');
  });

  it('keeps the PO limits to purchasing:approve, so a reader can’t size an order from its waiting-for-approval', async () => {
    const at = await setup();
    const approver = await person(['purchasing:read', 'purchasing:approve']);
    const status = async (as: Principal) => {
      const s = await serve(as);
      try { return (await s.get(requestFor(listPurchaseOrderLimits, {}).path)).status; } finally { await s.stop(); }
    };
    expect([await status(at.keeper), await status(at.buyer), await status(approver)]).toEqual([403, 403, 200]);
  });

  // Stores reads orders without prices (RAD-278); whoever raises or approves one must see them.
  it('keeps cost:read on every built-in role that raises or approves purchase orders', async () => {
    const { rows } = await su.query<{ role: string }>(`select distinct role from radcore.role_grants g where permission in ('purchasing:write', 'purchasing:approve')
      and role not like 't\\_%' and not exists (select 1 from radcore.role_grants c where c.role = g.role and c.permission = 'cost:read')`);
    expect(rows).toEqual([]);
  });
});
