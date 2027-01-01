// D-105 (RAD-278; ADR-006 §4) on a real PostgreSQL, as the runtime login: a serialised item is costed unit by unit.
// The ADR's worked figures, a price difference on the units, a cancellation refused once a unit's cost has changed, a
// unit coming back at what it went out at, and the commit check (RA007) holding a place to its units' costs.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear, postEntry, type JournalLine } from '@radcore/lib-accounts';
import { dec, moneyString, quantityString, unitPriceString } from '@radcore/lib-common';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace, reverseStock, type PostedMovement, type StockPosting } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const staff: Principal = { kind: 'user', userId: '00000000-0000-4000-8000-000000000105', permissions: ['items:write', 'locations:write'] };
const q = (s: string) => quantityString().parse(s);
const r = (s: string) => unitPriceString().parse(s);
const m = (s: string) => moneyString({ signed: true }).parse(s);
const tag = () => randomBytes(6).toString('hex').toUpperCase();

describe.skipIf(!url || !superUrl)('a serialised item costed unit by unit', () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);
  const post = (p: Omit<StockPosting, 'sourceTable' | 'sourceId' | 'businessDate'>, sourceId: string = randomUUID()) =>
    run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId, businessDate: DATE, ...p }));
  const code = (done: Promise<unknown>) => done.then(() => 'ok',
    (e: unknown) => (e instanceof AppError ? e.code : String((e as { cause?: { code?: string } }).cause?.code ?? e)));

  // Five vehicles, three bought at 60,000 and two at 45,000, in one store.
  async function fleet() {
    const at = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const { id: itemId } = await addItem(ctx, { sku: `U-${tag()}`, name: 'Made-up scooter', categoryId, hsn: '8711', unit: 'NOS',
        barcode: null, serialised: true, hasChassis: false });
      const place = async () => (await addPlace(ctx, { code: `L${tag()}`, name: `store ${tag()}`, kind: 'store' })).id;
      return { itemId, store: await place(), other: await place() };
    });
    const units = [1, 2, 3, 4, 5].map((n) => ({ serialNo: `V${String(n)}-${tag()}` }));
    const serial = (n: number) => units[n - 1]?.serialNo ?? '';
    for (const [batchNo, from, to, rate] of [['A', 0, 3, '60000'], ['B', 3, 5, '45000']] as const) {
      await post({ ins: [{ itemId: at.itemId, locationId: at.store, qty: q(String(to - from)), rate: r(rate),
        batches: [{ batchNo, qty: q(String(to - from)) }], units: units.slice(from, to) }] });
    }
    const batchOf = async (serialNo: string) => (await su.query<{ batch_id: string }>('select batch_id from radcore.units where serial_no = $1', [serialNo]))
      .rows[0]?.batch_id ?? null;
    const out = async (n: number, sourceId?: string) => post({ outs: [{ itemId: at.itemId, locationId: at.store, sourceLineId: randomUUID(), qty: q('1'),
      delivery: true, batches: [{ batchId: await batchOf(serial(n)), qty: q('1') }], units: [{ serialNo: serial(n) }] }] }, sourceId);
    const costs = async () => (await su.query<{ cost: string }>('select cost from radcore.units where item_id = $1 order by serial_no', [at.itemId]))
      .rows.map((x) => x.cost);
    const value = async (locationId: string) => (await su.query<{ value: string }>(`select coalesce(sum(case direction when 'out' then -value else value end), 0)
      ::numeric(14,2)::text as value from radcore.stock_movements where item_id = $1 and location_id = $2`, [at.itemId, locationId])).rows[0]?.value;
    // A bill's price difference with its entry, as a bill posts it.
    const revalue = (amount: string, sourceId: string = randomUUID()) => run(async (ctx) => {
      const moved = await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId, businessDate: DATE,
        revalues: [{ itemId: at.itemId, locationId: at.store, value: m(amount) }] });
      const down = dec(amount).isNegative();
      const lines = moved.flatMap((x: PostedMovement): JournalLine[] => {
        const size = m(dec(x.value).abs().toFixed(2));
        const stock = { account: { system: 'stock' }, itemId: x.itemId, locationId: x.locationId };
        const cogs = { account: { system: 'cogs' } };
        return down ? [{ ...cogs, debit: size }, { ...stock, credit: size }] : [{ ...stock, debit: size }, { ...cogs, credit: size }];
      });
      await postEntry(ctx, { kind: 'revaluation', businessDate: DATE, source: { table: SOURCE_TABLE, id: sourceId }, lines });
      return moved;
    });
    return { ...at, serial, out, costs, value, revalue, batchOf };
  }

  it('moves each unit at its own cost, not at the average', async () => {
    const f = await fleet();
    const [sold] = await f.out(4);
    expect(sold?.value).toBe('45000.00');
    expect(await f.value(f.store)).toBe('225000.00');
  });

  it('shares a price difference over the units at the place, and never takes a cost below 0', async () => {
    const f = await fleet();
    await f.revalue('100.01');
    expect(await f.costs()).toEqual(['60020.00', '60020.00', '60020.00', '45020.00', '45020.01']);
    // 255,100.01 asked off: 51,020.00 each (the last 51,020.01), but the two cheaper units only have their own cost to give.
    const [moved] = await f.revalue('-255100.01');
    expect(moved?.value).toBe('-243100.01');
    expect(await f.costs()).toEqual(['9000.00', '9000.00', '9000.00', '0.00', '0.00']);
    // The units' costs add up to the stock there, to the paisa.
    expect(await f.value(f.store)).toBe('27000.00');
  });

  it('takes a second difference on the same units from what the first left', async () => {
    const f = await fleet();
    const id = randomUUID();
    await run(async (ctx) => {
      const moved = await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: id, businessDate: DATE,
        revalues: ['-200000', '-200000'].map((value) => ({ itemId: f.itemId, locationId: f.store, value: m(value) })) });
      await postEntry(ctx, { kind: 'revaluation', businessDate: DATE, source: { table: SOURCE_TABLE, id }, lines: moved.flatMap((x): JournalLine[] => {
        const size = m(dec(x.value).abs().toFixed(2));
        return [{ account: { system: 'cogs' }, debit: size }, { account: { system: 'stock' }, itemId: x.itemId, locationId: x.locationId, credit: size }];
      }) });
    });
    expect(await f.costs()).toEqual(['0.00', '0.00', '0.00', '0.00', '0.00']);
  });

  it('refuses to cancel a transfer once a unit’s cost has changed', async () => {
    const f = await fleet();
    const transfer = randomUUID();
    const batchId = await f.batchOf(f.serial(1));
    await post({ transfers: [{ itemId: f.itemId, from: f.store, to: f.other, qty: q('1'), batches: [{ batchId, qty: q('1') }],
      units: [{ serialNo: f.serial(1) }] }] }, transfer);
    // The other place now holds one unit at 60,000.00; a difference makes it 60,010.00.
    await run(async (ctx) => {
      const id = randomUUID();
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: id, businessDate: DATE,
        revalues: [{ itemId: f.itemId, locationId: f.other, value: m('10.00') }] });
      await postEntry(ctx, { kind: 'revaluation', businessDate: DATE, source: { table: SOURCE_TABLE, id }, lines: [
        { account: { system: 'stock' }, itemId: f.itemId, locationId: f.other, debit: m('10.00') }, { account: { system: 'cogs' }, credit: m('10.00') }] });
    });
    expect(await code(run((ctx) => reverseStock(ctx, { sourceTable: SOURCE_TABLE, sourceId: transfer, businessDate: DATE })))).toBe('units_mismatch');
  });

  it('brings a cancelled delivery’s unit back at what it went out at', async () => {
    const f = await fleet();
    const delivery = randomUUID();
    await f.out(4, delivery);
    const back = await run(async (ctx) => {
      const moved = await reverseStock(ctx, { sourceTable: SOURCE_TABLE, sourceId: delivery, businessDate: DATE });
      await postEntry(ctx, { kind: 'opening', businessDate: DATE, source: { table: SOURCE_TABLE, id: delivery }, lines: moved.flatMap((x) => [
        { account: { system: 'stock' }, itemId: x.itemId, locationId: x.locationId, debit: x.value },
        { account: { system: 'opening_equity' }, credit: x.value }]) });
      return moved;
    });
    expect(back.map((x) => x.value)).toEqual(['45000.00']);
    expect(await f.value(f.store)).toBe('270000.00');
  });

  // RA007: a movement whose value isn't its units' costs is refused at commit, whatever wrote it.
  it('refuses at commit a value that leaves a place unequal to its units', async () => {
    const f = await fleet();
    await su.query("with p as (select set_config('app.principal', 'system:test', true)) update radcore.units set cost = cost + 1 from p where item_id = $1", [f.itemId]);
    expect(await code(f.out(1))).toBe('RA007');
  });
});
