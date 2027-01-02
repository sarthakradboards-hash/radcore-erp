// RAD-256 (ADR-007 §1) on a real PostgreSQL, as the runtime login: what the order list says is delivered, billed and ready. Deliveries
// commit; invoices, returns and credit notes post in a transaction that is rolled back (books-turn.ts). Each test makes its own party
// and items. Every time `read` reads an order it holds the badges equal to delivered.ts's per-line figures, and v_order_progress, which the
// filters read, equal to both.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, sightOf, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, decideApproval, principalId, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addCreditNote, addDelivery, addDeliveryReturn, addInvoice, addOrder, askCreditNoteApproval, cancelInvoiceNow, closeOrderNow,
  confirmOrderNow, creditNoteApprovalSpec, getDeliveryById, getInvoiceById, getOrderById, listOrdersPage, postDeliveryNow,
  postDeliveryReturnNow, postInvoiceNow,
} from '@radcore/lib-sales';
import { addCategory, addItem, addPlace, postUnitEvents } from '@radcore/lib-stock';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rawOf } from '../packages/db/src/tx.ts';
import { mayUse } from '../packages/lib-platform/src/scope.ts';
import { takeBooksTurn } from './books-turn.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const FROM = '2026-11-01';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'invoices:cancel', 'credit_notes:write', 'parties:write',
  'parties:manage', 'items:write', 'locations:write', 'cost:read', 'gst:write'];
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
class RolledBack extends Error {}

describe.skipIf(!url || !superUrl)('order progress', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  beforeAll(() => owners(su, staff));
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  async function inBooks<R>(fn: (ctx: Ctx) => Promise<R>): Promise<R> {
    let out: R | undefined;
    await run(async (ctx) => {
      await takeBooksTurn(ctx);
      out = await fn(ctx);
      throw new RolledBack();
    }).catch((e: unknown) => {
      if (!(e instanceof RolledBack)) throw e;
    });
    return out as R;
  }

  type Spec = { stock?: number; serials?: string[]; service?: boolean };
  /** A customer, a store and these items, each stocked and counted whole, serialised with these serials, or a service. */
  async function world(...specs: Spec[]) {
    const base = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: '12 MG Road', addressLine2: null, city: 'Pune', pincode: '411001' });
      await setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: moneyString().parse('100000000'), reason: 'Test' });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      return { partyId, placeId, categoryId };
    });
    const item = async (o: Spec) => {
      const made = await run(async (ctx) => {
        const hsn = `8716${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
        await putGstRate(ctx, { hsn, effectiveFrom: FROM, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
        const { id } = await addItem(ctx, { sku: `I-${tag()}`, name: 'Scooter', categoryId: base.categoryId, hsn, unit: 'NOS', barcode: null,
          serialised: o.serials !== undefined, hasChassis: false, purchasePrice: unitPriceString().parse('1') });
        const n = o.serials?.length ?? o.stock ?? 0;
        if (n > 0) {
          await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: id,
            locationId: base.placeId, qty: q(String(n)), rate: unitPriceString().parse('100'), batches: [{ batchNo: 'B1', qty: q(String(n)) }],
            ...(o.serials === undefined ? {} : { units: o.serials.map((serialNo) => ({ serialNo, condition: 'new' as const })) }) }] });
        }
        return id;
      });
      if (o.service === true) {
        await su.query("with p as (select set_config('app.principal', 'system:test', true)) update radcore.items set stocked = false from p where id = $1", [made]);
      }
      const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made]);
      return { id: made, batchId: batch?.id ?? '' };
    };
    const items: { id: string; batchId: string }[] = [];
    for (const spec of specs) items.push(await item(spec));
    await priceListFrom(su, FROM, Object.fromEntries(items.map((i) => [i.id, '80000'])), { partyId: base.partyId });
    return { ...base, items: items as [Item, ...Item[]] };
  }
  type World = Awaited<ReturnType<typeof world>>;
  type Item = { id: string; batchId: string };

  const lines = (of: readonly [Item, string][]) => of.map(([item, qty]) => ({ itemId: item.id, qty: q(qty),
    rate: unitPriceString().parse('80000'), discountPercent: percentString({ max: '100' }).parse('0') }));
  /** An order, confirmed unless `draft`: its id and its lines' ids. */
  const order = (at: World, of: readonly [Item, string][], o: { draft?: boolean; on?: string; as?: Principal } = {}) => run(async (ctx) => {
    const { id } = await addOrder(ctx, { partyId: at.partyId, businessDate: o.on ?? DATE, notes: null, lines: lines(of) });
    if (o.draft !== true) await confirmOrderNow(ctx, { id });
    return { id, lineIds: (await getOrderById(ctx, { id })).lines.map((l) => l.id) };
  }, o.as);
  const deliver = (at: World, orderId: string, lineId: string, item: Item, qty: string) => run(async (ctx) => {
    const { id } = await addDelivery(ctx, { orderId, locationId: at.placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: lineId, qty: q(qty), batches: [{ batchId: item.batchId, qty: q(qty) }], serials: [] }] });
    await postDeliveryNow(ctx, { id });
    return { id, lineId: (await getDeliveryById(ctx, { id })).lines[0]?.id ?? '' };
  });
  /** What the order says, and it says it as delivered.ts's per-line figures would. */
  const read = async (ctx: Ctx, id: string) => {
    const o = await getOrderById(ctx, { id });
    const all = (of: (l: (typeof o.lines)[number]) => string) => {
      const shares = o.lines.map((l) => [Number(of(l)), Number(l.qty)] as const);
      if (shares.every(([done, qty]) => done >= qty)) return 'all';
      return shares.every(([done]) => done <= 0) ? 'none' : 'part';
    };
    const shown = o.status === 'confirmed' || o.status === 'closed';
    expect([o.delivered, o.invoiced]).toEqual(shown ? [all((l) => l.delivered), all((l) => l.invoiced)] : [null, null]);
    const view = await rawOf(ctx.tx).execute(sql`select delivered, invoiced from radcore.v_order_progress where order_id = ${id}`);
    expect((view as unknown as { rows: unknown[] }).rows).toEqual(shown ? [{ delivered: o.delivered, invoiced: o.invoiced }] : []);
    return [o.delivered, o.invoiced, o.stock];
  };

  it('follows deliveries, a return, invoices, a cancelled invoice, a credit note and closing short', async () => {
    const { rows: [approverRow] } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Approver', 'accounts' from p returning id`,
    [`order-progress-${randomUUID()}@example.test`]);
    const approver: Principal = { kind: 'user', userId: approverRow?.id ?? '', permissions: ['credit_notes:approve'], role: 'accounts' };
    const at = await world({ stock: 5 });
    const [item] = at.items;
    const draft = await order(at, [[item, '1']], { draft: true });
    const made = await order(at, [[item, '2']]);
    const lineId = made.lineIds[0] ?? '';
    expect(await run((ctx) => read(ctx, draft.id))).toEqual([null, null, null]);
    expect(await run((ctx) => read(ctx, made.id))).toEqual(['none', 'none', 'ready']);
    const first = await deliver(at, made.id, lineId, item, '1');
    const second = await deliver(at, made.id, lineId, item, '1');
    expect(await run((ctx) => read(ctx, made.id))).toEqual(['all', 'none', null]);
    await inBooks(async (ctx) => {
      const bill = async () => {
        const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
          lines: [{ deliveryLineId: first.lineId, qty: q('1') }] });
        await postInvoiceNow(ctx, { id });
        return id;
      };
      const wrong = await bill();
      expect(await read(ctx, made.id)).toEqual(['all', 'part', null]);
      await cancelInvoiceNow(ctx, { id: wrong, businessDate: DATE, reason: 'Billed in error' });
      expect(await read(ctx, made.id)).toEqual(['all', 'none', null]);

      // A credit note changes neither.
      const invoiceId = await bill();
      const invoiceLineId = (await getInvoiceById(ctx, { id: invoiceId })).lines[0]?.id ?? '';
      const note = await addCreditNote(ctx, { invoiceId, kind: 'value', businessDate: DATE, locationId: null, reason: 'Discount agreed',
        refund: null, lines: [{ invoiceLineId, taxable: moneyString().parse('100') }] });
      const asked = await askCreditNoteApproval(ctx, { id: note.id });
      await rawOf(ctx.tx).execute(sql`select set_config('app.principal', ${principalId(approver)}, true)`);
      const can = (permission: string, record?: { owner: string }) => mayUse(approver, permission, record);
      await decideApproval(Object.freeze({ ...ctx, principal: approver, can, shows: sightOf(approver.permissions), see: (p: string, r: { owner: string }) => {
        if (!can(p, r)) throw new AppError('not_found', 'Not found');
      } }), creditNoteApprovalSpec, asked.id, { decision: 'approve', versionHash: asked.versionHash });
      await rawOf(ctx.tx).execute(sql`select set_config('app.principal', ${principalId(ctx.principal)}, true)`);
      expect(await read(ctx, made.id)).toEqual(['all', 'part', null]);

      // A return reopens the order: the goods are to go again, and there's stock for them.
      const back = await addDeliveryReturn(ctx, { deliveryId: second.id, locationId: at.placeId, businessDate: DATE, reason: 'Came back', notes: null,
        lines: [{ deliveryLineId: second.lineId, qty: q('1'), batches: [{ batchId: item.batchId, qty: q('1') }], serials: [] }] });
      await postDeliveryReturnNow(ctx, { id: back.id });
      expect(await read(ctx, made.id)).toEqual(['part', 'part', 'ready']);
      await closeOrderNow(ctx, { id: made.id, reason: 'Customer took one' });
      expect(await read(ctx, made.id)).toEqual(['part', 'part', null]);
    });
  });

  it('needs stock for both lines of one item, and none for a service line', async () => {
    const at = await world({ stock: 3 }, { service: true });
    const [item, service] = at.items as [Item, Item];
    const both = await order(at, [[item, '2'], [item, '2'], [service, '1']]);
    const enough = await order(at, [[item, '2'], [item, '1'], [service, '1']]);
    const serviceOnly = await order(at, [[service, '1']]);
    expect(await run((ctx) => read(ctx, both.id))).toEqual(['none', 'none', 'waiting']);
    expect(await run((ctx) => read(ctx, enough.id))).toEqual(['none', 'none', 'ready']);
    expect(await run((ctx) => read(ctx, serviceOnly.id))).toEqual(['none', 'none', null]);
    // The goods delivered and not the service: in part.
    await deliver(at, enough.id, enough.lineIds[0] ?? '', item, '2');
    await deliver(at, enough.id, enough.lineIds[1] ?? '', item, '1');
    expect(await run((ctx) => read(ctx, enough.id))).toEqual(['part', 'none', null]);
  });

  it('doesn’t count stock in the service bay, rejects or demo, nor a unit there', async () => {
    const at = await world({}, { serials: [] });
    const [counted, serial] = at.items as [Item, Item];
    const made = await order(at, [[counted, '1'], [serial, '1']]);
    const receive = (item: Item, placeId: string, serialNo?: string) => run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE,
      sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: item.id, locationId: placeId, qty: q('1'),
        rate: unitPriceString().parse('100'), batches: [{ batchNo: `B-${tag()}`, qty: q('1') }],
        ...(serialNo === undefined ? {} : { units: [{ serialNo, condition: 'new' as const }] }) }] }));
    for (const kind of ['service_bay', 'rejected', 'demo'] as const) {
      const { id } = await run((ctx) => addPlace(ctx, { code: `L${tag()}`, name: `Place ${tag()}`, kind }));
      await receive(counted, id);
      await receive(serial, id, `SN-${tag()}`);
    }
    expect(await run((ctx) => read(ctx, made.id))).toEqual(['none', 'none', 'waiting']);
    await receive(counted, at.placeId);
    expect((await run((ctx) => read(ctx, made.id)))[2]).toBe('waiting');
    await receive(serial, at.placeId, `SN-${tag()}`);
    expect((await run((ctx) => read(ctx, made.id)))[2]).toBe('ready');
  });

  it('counts a unit booked for an order for it alone', async () => {
    const serials = [`SN-${tag()}`, `SN-${tag()}`];
    const at = await world({ serials });
    const [item] = at.items;
    const [mine, other, third] = [await order(at, [[item, '1']]), await order(at, [[item, '1']]), await order(at, [[item, '1']])];
    const book = (serialNo: string, promisedTo: string) => run((ctx) => postUnitEvents(ctx, { sourceTable: SOURCE_TABLE,
      sourceId: randomUUID(), businessDate: DATE, changes: [{ kind: 'reserved', itemId: item.id, serialNo, promisedTo }] }));
    await book(serials[0] ?? '', mine.lineIds[0] ?? '');
    const stock = () => run(async (ctx) => [(await read(ctx, mine.id))[2], (await read(ctx, third.id))[2]]);
    expect(await stock()).toEqual(['ready', 'ready']);
    await book(serials[1] ?? '', other.lineIds[0] ?? '');
    expect(await stock()).toEqual(['ready', 'waiting']);
  });

  it('filters the whole list, only over orders the reader may see, and reads stock once for the page', async () => {
    const own: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope: ['sales:read'] };
    const at = await world({ stock: 5 });
    const [item] = at.items;
    // The two oldest are the only ones delivered in part; a page of one without the filter doesn't reach them.
    const part = async (on: string) => {
      const made = await order(at, [[item, '2']], { on });
      await deliver(at, made.id, made.lineIds[0] ?? '', item, '1');
      return made;
    };
    const [older, old] = [await part('2026-11-13'), await part('2026-11-14')];
    const middle = await order(at, [[item, '1']]);
    const newest = await order(at, [[item, '1']]);
    // Not the newest: a page of one must still hold an order with goods to go, or there's no stock to read.
    await deliver(at, middle.id, middle.lineIds[0] ?? '', item, '1');
    const page = (filter: { delivered?: 'none' | 'part' | 'all'; invoiced?: 'none' | 'part' | 'all' }, limit = 1, as?: Principal) =>
      run(async (ctx) => (await listOrdersPage(ctx, { limit, filter: { partyId: at.partyId, ...filter } })).items.map((o) => o.id), as);
    expect(await page({})).toEqual([newest.id]);
    expect(await page({ delivered: 'all' }, 5)).toEqual([middle.id]);
    expect(await page({ delivered: 'none' }, 5)).toEqual([newest.id]);
    expect(await page({ delivered: 'part', invoiced: 'none' }, 5)).toEqual([old.id, older.id]);
    // The next page of a filtered list carries on inside it.
    const second = await run(async (ctx) => {
      const filter = { partyId: at.partyId, delivered: 'part' as const };
      const first = await listOrdersPage(ctx, { limit: 1, filter });
      const then = await listOrdersPage(ctx, { limit: 1, filter, after: first.next ?? '' });
      return [first.items[0]?.id, then.items[0]?.id, then.next];
    });
    expect(second).toEqual([old.id, older.id, null]);
    expect(await page({ invoiced: 'part' })).toEqual([]);
    expect(await page({ delivered: 'part' }, 1, own)).toEqual([]);

    const spy = vi.spyOn(pg.Client.prototype, 'query');
    const stockReads = async (limit: number) => {
      spy.mockClear();
      await page({}, limit);
      return spy.mock.calls.filter(([c]) => /"(stock_movements|units|items)"/.test(typeof c === 'string' ? c : (c as { text: string }).text)).length;
    };
    const [one, three] = [await stockReads(1), await stockReads(3)];
    spy.mockRestore();
    expect(one).toBeGreaterThan(0);
    expect(three).toBe(one);
  });
});
