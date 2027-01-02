// RAD-144's stock reads on a real PostgreSQL, over real HTTP through the generic handler, as the stock screens call
// them: what's on hand, item by place, its value masked without cost:read; and the units, by serial, with a unit's
// trail. Each test makes its own items and places, named by a tag, so the shuffled order and other files don't matter.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import { loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace, addTransfer, stockReportExports } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import stockRoutes from '../apps/api/src/routes/stock.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: ['stock:read', 'cost:read', 'items:write', 'locations:write', 'reports:read'] };
const operations: Principal = { kind: 'user', userId: randomUUID(), permissions: ['stock:read', 'reports:read'] };
const q = (s: string) => quantityString().parse(s);
const r = (s: string) => unitPriceString().parse(s);
const tag = () => randomBytes(6).toString('hex').toUpperCase();

type Page<T> = { items: T[]; next: string | null };
type Position = { sku: string; locationName: string; qty: string; value: unknown; batches: { batchNo: string | null; qty: string }[] };
type Unit = { id: string; serialNo: string; locationName: string | null; ownership: string; condition: string; promised: boolean };

describe.skipIf(!url)('the stock reads', () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => { await pool.end(); });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);

  /** GET `path` with `input` as `who`, through the handler: its status and body. */
  async function get<T>(who: Principal, path: string, input: unknown): Promise<{ status: number; body: T }> {
    const config = loadConfig(testSettings(), 'api');
    const app = createApp(config, { info: () => undefined, error: () => undefined }, { db, authenticate: async () => who, routes: stockRoutes });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
        // As the screens' browser sends it: only a same-origin request sees a cost unmasked (ADR-005 §7c).
        { headers: { origin: config.publicOrigin, 'sec-fetch-site': 'same-origin' } });
      return { status: res.status, body: await res.json() as T };
    } finally {
      await server.stop();
    }
  }

  /** PAD (two batches, 5 at 600.00 in all), BIKE (serialised, 2 units at 1,000.00) and ZERO (1) into place A; 1 PAD, 1 BIKE
   * and the ZERO moved to B, so A holds no ZERO. */
  async function setup() {
    const t = tag();
    const made = await run(async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${t}` });
      const item = async (sku: string, serialised: boolean) => (await addItem(ctx, { sku: `${sku}-${t}`, name: `${sku} ${t}`, categoryId, hsn: '8714',
        unit: 'NOS', barcode: null, serialised, hasChassis: false })).id;
      const [pad, bike, zero] = [await item('PAD', false), await item('BIKE', true), await item('ZERO', false)];
      const place = async (code: string) => (await addPlace(ctx, { code: `${code}${t}`, name: `Place ${code}${t}`, kind: 'stores', partyId: null })).id;
      const [a, b] = [await place('A'), await place('B')];
      const serials = [`SA-${t}`, `SB-${t}`];
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [
        { itemId: pad, locationId: a, qty: q('3'), rate: r('100'), batches: [{ batchNo: 'P1', qty: q('3') }] },
        { itemId: pad, locationId: a, qty: q('2'), rate: r('150'), batches: [{ batchNo: 'P2', qty: q('2') }] },
        { itemId: bike, locationId: a, qty: q('2'), rate: r('1000'), batches: [{ batchNo: 'K1', qty: q('2') }],
          units: serials.map((serialNo) => ({ serialNo })) },
        { itemId: zero, locationId: a, qty: q('1'), rate: r('50'), batches: [{ batchNo: 'Z1', qty: q('1') }] }] });
      return { t, pad, bike, zero, a, b, serials };
    });
    const { pad, bike, zero, a, b, serials } = made;
    // The move in a save of its own, once the batches it names are committed.
    await run(async (ctx) => {
      const lot = async (itemId: string, no: string) => (await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1 and batch_no = $2',
        [itemId, no])).rows[0]?.id ?? '';
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, transfers: [
        { itemId: pad, from: a, to: b, sourceLineId: null, qty: q('1'), batches: [{ batchId: await lot(pad, 'P1'), qty: q('1') }] },
        { itemId: bike, from: a, to: b, sourceLineId: null, qty: q('1'), batches: [{ batchId: await lot(bike, 'K1'), qty: q('1') }],
          units: [{ serialNo: serials[1] ?? '' }], unitEvent: 'moved' },
        { itemId: zero, from: a, to: b, sourceLineId: null, qty: q('1'), batches: [{ batchId: await lot(zero, 'Z1'), qty: q('1') }] }] });
    });
    return made;
  }

  it('lists what is on hand by item then place, a page at a time, with each value only for cost:read', async () => {
    const at = await setup();
    const input = (after?: string) => ({ filter: { search: at.t }, limit: 3, ...(after === undefined ? {} : { after }) });
    const first = await get<Page<Position>>(staff, '/stock/positions', input());
    const second = await get<Page<Position>>(staff, '/stock/positions', input(first.body.next ?? ''));
    expect([first.status, first.body.items.length, second.body.items.length, second.body.next]).toEqual([200, 3, 2, null]);
    const rows = [...first.body.items, ...second.body.items];
    // By SKU (BIKE before PAD), then place code (A before B); batches by number.
    expect(rows.map((p) => [p.sku, p.locationName, p.qty, p.batches.map((b) => `${b.batchNo ?? '?'} ${b.qty}`)])).toEqual([
      [`BIKE-${at.t}`, `Place A${at.t}`, '1.000', ['K1 1.000']], [`BIKE-${at.t}`, `Place B${at.t}`, '1.000', ['K1 1.000']],
      [`PAD-${at.t}`, `Place A${at.t}`, '4.000', ['P1 2.000', 'P2 2.000']], [`PAD-${at.t}`, `Place B${at.t}`, '1.000', ['P1 1.000']],
      // ZERO is all at B now: A's position nets to nothing and isn't listed.
      [`ZERO-${at.t}`, `Place B${at.t}`, '1.000', ['Z1 1.000']],
    ]);
    // The values: BIKE's 1,000.00 a place; PAD's 600.00 split between the places by the move.
    const value = (p: Position | undefined) => Number(p?.value);
    expect([value(rows[0]), value(rows[1]), value(rows[2]) + value(rows[3])]).toEqual([1000, 1000, 600]);
    const masked = await get<Page<Position>>(operations, '/stock/positions', { filter: { itemId: at.pad }, limit: 10 });
    expect(masked.body.items.map((p) => typeof p.value === 'object' && p.value !== null && 'masked' in p.value)).toEqual([true, true]);
    // One place's positions only.
    expect((await get<Page<Position>>(staff, '/stock/positions', { filter: { locationId: at.b }, limit: 10 })).body.items.map((p) => p.sku))
      .toEqual([`BIKE-${at.t}`, `PAD-${at.t}`, `ZERO-${at.t}`]);
  });

  // RAD-160 (ADR-009 §13): the same positions as at a date, with each one's rate and the filter's whole value.
  it('values stock as at a date, each position with its rate and the total, costs masked without cost:read', async () => {
    const at = await setup();
    type Valued = Page<Position & { rate: unknown }> & { asAt: string; totals: { value: unknown } };
    const on = async (who: Principal, asAt: string) => (await get<Valued>(who, '/reports/stock-valuation', { filter: { search: at.t, asAt }, limit: 10 })).body;
    // The day before the goods came in: nothing.
    expect(await on(staff, '2026-11-14')).toMatchObject({ asAt: '2026-11-14', items: [], totals: { value: '0.00' } });
    const v = await on(staff, DATE);
    expect(v.items.map((p) => [p.sku, p.locationName, p.qty])).toEqual([[`BIKE-${at.t}`, `Place A${at.t}`, '1.000'],
      [`BIKE-${at.t}`, `Place B${at.t}`, '1.000'], [`PAD-${at.t}`, `Place A${at.t}`, '4.000'], [`PAD-${at.t}`, `Place B${at.t}`, '1.000'],
      [`ZERO-${at.t}`, `Place B${at.t}`, '1.000']]);
    // BIKE at 1,000.00 a unit; the whole: 2,000.00 of BIKE, 600.00 of PAD and 50.00 of ZERO.
    expect([v.items[0]?.rate, v.totals.value]).toEqual(['1000.000000', '2650.00']);
    const masked = await on(operations, DATE);
    const isMasked = (x: unknown) => typeof x === 'object' && x !== null && 'masked' in x;
    expect([masked.items.every((p) => isMasked(p.value) && isMasked(p.rate)), isMasked(masked.totals.value)]).toEqual([true, true]);
    // Its export writes the figures as the screen shows them, not at their columns' places (e2e-2 on #543): 1, not
    // 1.000; 1000.00, not 1000.000000.
    const dir = await mkdtemp(join(tmpdir(), 'valuation-'));
    try {
      const path = join(dir, 'valuation.csv');
      await run((ctx) => stockReportExports[0]?.write(ctx, { search: at.t, asAt: DATE }, path, 100) ?? Promise.reject(new Error('no export')));
      const lines = (await readFile(path, 'utf8')).replace(/^﻿/, '').trimEnd().split('\n');
      expect(lines[1]).toMatch(new RegExp(`^BIKE-${at.t},[^,]+,Place A${at.t},[A-Z]{3},1,1000\\.00,1000\\.00$`));
      expect(lines.at(-1)).toBe(',Total,,,,,2650.00');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('lists the units by serial a page at a time, finds one by its prefix, and shows its trail', async () => {
    const at = await setup();
    const first = await get<Page<Unit>>(operations, '/stock/units', { filter: { itemId: at.bike }, limit: 1 });
    const second = await get<Page<Unit>>(operations, '/stock/units', { filter: { itemId: at.bike }, limit: 1, after: first.body.next });
    expect([...first.body.items, ...second.body.items].map((u) => [u.serialNo, u.locationName, u.ownership, u.condition, u.promised])).toEqual([
      [at.serials[0], `Place A${at.t}`, 'ours', 'new', false], [at.serials[1], `Place B${at.t}`, 'ours', 'new', false]]);
    expect(second.body.next).toBeNull();
    const found = await get<Page<Unit>>(operations, '/stock/units', { filter: { search: `sb-${at.t.toLowerCase()}` }, limit: 10 });
    expect(found.body.items.map((u) => u.serialNo)).toEqual([at.serials[1]]);
    const unit = await get<Unit & { events: { kind: string; locationName: string | null; source: { table: string } }[] }>(operations,
      `/stock/units/${found.body.items[0]?.id ?? ''}`, {});
    expect(unit.body.events.map((e) => [e.kind, e.locationName, e.source.table])).toEqual([
      ['received', `Place A${at.t}`, SOURCE_TABLE], ['moved', `Place B${at.t}`, SOURCE_TABLE]]);
    // Each unit's own cost (D-105), not its item's average: a third bike comes in dearer than the two before it.
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [
      { itemId: at.bike, locationId: at.a, qty: q('1'), rate: r('1400'), batches: [{ batchNo: 'K2', qty: q('1') }], units: [{ serialNo: `SC-${at.t}` }] }] }));
    const dear = await get<Page<{ cost: unknown }>>(staff, '/stock/units', { filter: { search: `sc-${at.t.toLowerCase()}` }, limit: 1 });
    expect(dear.body.items[0]?.cost).toBe('1400.00');
    // In the list and on a unit's page, and masked without cost:read.
    const costs = async (who: Principal) => [
      (await get<Page<{ cost: unknown }>>(who, '/stock/units', { filter: { itemId: at.bike }, limit: 1 })).body.items[0]?.cost,
      (await get<{ cost: unknown }>(who, `/stock/units/${found.body.items[0]?.id ?? ''}`, {})).body.cost];
    expect(await costs(staff)).toEqual(['1000.00', '1000.00']);
    expect(await costs(operations)).toEqual([expect.objectContaining({ masked: expect.any(String) }), expect.objectContaining({ masked: expect.any(String) })]);
    const missing = await get<{ code: string }>(operations, `/stock/units/${randomUUID()}`, {});
    expect([missing.status, missing.body.code]).toEqual([404, 'not_found']);
  });

  it('lists an item’s movements newest first with a running balance, its value only for cost:read (D-034)', async () => {
    const at = await setup();
    type Move = { direction: string; qty: string; balance: string; value: unknown; locationName: string; number: string | null; batches: { batchNo: string | null; qty: string }[] };
    const read = async (who: Principal, filter: object) => {
      const first = await get<Page<Move>>(who, '/stock/movements', { filter, limit: 3 });
      const rest = first.body.next === null ? [] : (await get<Page<Move>>(who, '/stock/movements', { filter, limit: 3, after: first.body.next })).body.items;
      return [...first.body.items, ...rest];
    };
    const all = await read(staff, { itemId: at.pad });
    // 3 and 2 came into A in one save, then 1 of P1 moved to B in another. Newest first; one save's lines have no order.
    expect(all.map((m) => `${m.direction} ${m.qty} ${m.locationName.slice(0, 7)} ${m.number}`).toSorted()).toEqual(
      ['in 1.000 Place B null', 'in 2.000 Place A null', 'in 3.000 Place A null', 'out 1.000 Place A null']);
    expect([all[0]?.balance, all.slice(2).map((m) => m.direction), all[2]?.balance]).toEqual(['5.000', ['in', 'in'], '5.000']);
    expect(all.find((m) => m.qty === '3.000')?.batches).toEqual([{ batchNo: 'P1', qty: '3.000' }]);
    expect((await read(staff, { itemId: at.pad, locationId: at.b })).map((m) => [m.direction, m.balance])).toEqual([['in', '1.000']]);
    expect(typeof all[0]?.value).toBe('string');
    expect(typeof (await read(operations, { itemId: at.pad }))[0]?.value).toBe('object');
  });

  it('numbers a movement’s document only for someone who may see that document (D-034)', async () => {
    const at = await setup();
    const batchId = (await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1 and batch_no = $2', [at.pad, 'P2'])).rows[0]?.id ?? '';
    const mover = { ...staff, permissions: [...staff.permissions, 'stock:move'] };
    await runInTransaction(db, WRITE, mover, randomUUID(), (ctx) => addTransfer(ctx, { fromId: at.a, toId: at.b, businessDate: DATE, reason: 'Moved',
      lines: [{ itemId: at.pad, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] }));
    const newest = async (who: Principal) => (await get<Page<{ number: string | null }>>(who, '/stock/movements', { filter: { itemId: at.pad }, limit: 1 })).body.items[0]?.number;
    expect(await newest(staff)).toEqual(expect.any(String));
    // Their own stock documents only, and this transfer is someone else's.
    expect(await newest({ kind: 'user', userId: randomUUID(), permissions: ['stock:read'], ownScope: ['stock:read'] })).toBeNull();
  });

  it('lists the items short of their minimum, counting only what is on hand at sellable places (D-033)', async () => {
    const t = tag();
    await run(async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: `Min ${t}` });
      const item = async (sku: string, minQty: string | null) => (await addItem(ctx, { sku: `${sku}-${t}`, name: `${sku} ${t}`, categoryId, hsn: '8714',
        unit: 'NOS', barcode: null, serialised: false, hasChassis: false, minQty: minQty === null ? null : q(minQty) })).id;
      const place = async (kind: 'stores' | 'rejected') => (await addPlace(ctx, { code: `${kind}${t}`, name: `${kind} ${t}`, kind, partyId: null })).id;
      const [shelf, rejects] = [await place('stores'), await place('rejected')];
      const [short, enough] = [await item('SHORT', '3'), await item('ENOUGH', '1')];
      await item('NONE', '1');
      await item('UNWATCHED', null);
      const lot = (itemId: string, locationId: string, qty: string) => ({ itemId, locationId, qty: q(qty), rate: r('10'), batches: [{ batchNo: 'M1', qty: q(qty) }] });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
        ins: [lot(short, shelf, '1'), lot(short, rejects, '5'), lot(enough, shelf, '1')] });
    });
    const read = async (after?: string) => (await get<Page<{ itemId: string; sku: string; qty: string; minQty: string }>>(operations, '/stock/below-minimum',
      { filter: { search: t }, limit: 1, ...(after === undefined ? {} : { after }) })).body;
    const first = await read();
    expect([...first.items, ...(await read(first.next ?? '')).items].map((i) => [i.sku, i.qty, i.minQty]))
      .toEqual([[`NONE-${t}`, '0.000', '1.000'], [`SHORT-${t}`, '1.000', '3.000']]);
  });
});
