// RAD-95 (M2-07, ADR-006 §7, RC-063) on a real PostgreSQL 16, as the app login: the books check, in one REPEATABLE
// READ snapshot. After real postings the whole database is healthy. A movement written behind the engines' backs (as
// the owner, with the triggers off) is found: its value isn't in the books, and its batches don't add up. As at a
// date before it, the dated comparison leaves it out, while the current position still finds the batches. Each test
// uses an item and places of its own; the broken row is removed before the test ends.
import { randomBytes, randomUUID } from 'node:crypto';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { checkBooks } from '@radcore/lib-service';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addInvoice, postInvoiceNow } from '@radcore/lib-sales';
import { postedDelivery } from './delivered-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SNAPSHOT = { readOnly: true, isolation: 'repeatable read' } as const;
// 2032-33, a year no other file posts in.
const DAY = '2032-11-16';
const staff: Principal = { kind: 'system', name: 'test', permissions: ['items:write', 'locations:write', 'journal:read'] };
// Who delivers and invoices, for the Goods Delivered Not Invoiced piece (RAD-160).
const seller: Principal = { kind: 'user', userId: randomUUID(), permissions: ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write',
  'parties:write', 'parties:manage', 'items:write', 'locations:write', 'gst:write', 'cost:read', 'journal:read'] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the books check tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('the books check', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  beforeAll(() => owners(su, seller));
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);
  const check = (asAt?: string) => runInTransaction(db, SNAPSHOT, staff, randomUUID(),
    (ctx) => checkBooks(ctx, asAt === undefined ? {} : { asAt }));
  const setup = () => run(async (ctx) => {
    const { id: categoryId } = await addCategory(ctx, { name: `Books ${tag()}` });
    const { id: itemId } = await addItem(ctx, { sku: `B-${tag()}`, name: 'Brake-pad set', categoryId, hsn: '8708', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false });
    const place = async (kind: 'stores' | 'demo') => (await addPlace(ctx, { code: `L${tag()}`, name: `${kind} ${tag()}`, kind })).id;
    return { itemId, stores: await place('stores'), demo: await place('demo') };
  });

  it('finds the whole database healthy after real postings, in and moved', async () => {
    const { itemId, stores, demo } = await setup();
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DAY,
      ins: [{ itemId, locationId: stores, qty: q('3'), rate: unitPriceString().parse('250'), batches: [{ batchNo: `H${tag()}`, qty: q('3') }] }] }));
    const [{ batch = '' } = {}] = (await su.query<{ batch: string }>('select id as batch from radcore.batches where item_id = $1', [itemId])).rows;
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DAY,
      transfers: [{ itemId, from: stores, to: demo, qty: q('1'), batches: [{ batchId: batch, qty: q('1') }] }] }));
    expect(await check()).toEqual({ problems: [] });
    expect(await check(DAY)).toEqual({ problems: [] });
  });

  it('finds a movement written behind the engines’ backs, and as at an earlier date only what is current', async () => {
    const { itemId, demo } = await setup();
    const c = await su.connect();
    const later = '2032-12-01';
    const bad = randomUUID();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query('set local session_replication_role = replica');
      await c.query(`insert into radcore.stock_movements (id, item_id, location_id, source_table, source_id, direction, qty, value, business_date)
        values ($1, $2, $3, 'files', $4, 'in', 1, 50, $5)`, [bad, itemId, demo, randomUUID(), later]);
      await c.query('commit');
      const mine = (r: { problems: { check: string; itemId: string | null; locationId: string | null }[] }) =>
        r.problems.filter((p) => p.itemId === itemId).map((p) => [p.check, p.locationId]);
      expect(mine(await check())).toEqual([['stock_value', demo], ['batches', demo]]);
      expect(mine(await check(DAY))).toEqual([['batches', demo]]);
    } finally {
      await c.query('begin');
      await c.query('set local session_replication_role = replica');
      await c.query('delete from radcore.stock_movements where id = $1', [bad]);
      await c.query('commit');
      c.release();
    }
    expect(await check()).toEqual({ problems: [] });
  });

  // RAD-95's GRNI and JWCB pieces (ADR-006 §7, the architect's rulings): a Goods Received Not Billed or Job Work Charges
  // to be Billed line no document accounts for is found, in total, and as at a date before it the dated comparison
  // leaves it out.
  it('finds Goods Received Not Billed and Job Work Charges to be Billed the documents don’t account for, and as at an earlier date doesn’t', async () => {
    const c = await su.connect();
    const later = '2032-12-02';
    const entry = randomUUID();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query('set local session_replication_role = replica');
      await c.query(`insert into radcore.journal_entries (id, number, kind, business_date, source_table, source_id)
        values ($1, $2, 'opening', $3, 'files', $4)`, [entry, `T-${tag()}`, later, randomUUID()]);
      await c.query(`insert into radcore.journal_lines (entry_id, line_no, entry_kind, business_date, account_id, account_control_kind, debit, credit)
        select $1, n, 'opening', $2, a.id, a.control_kind, case when n < 3 then 1 else 0 end, case when n = 3 then 2 else 0 end
        from radcore.accounts a join (values ('grni', 1), ('jw_accrued', 2), ('opening_equity', 3)) k(key, n) on k.key = a.system_key`,
      [entry, later]);
      await c.query('commit');
      const grni = (r: { problems: { check: string }[] }) => r.problems.filter((p) => /^(grni|jwcb)/.test(p.check)).map((p) => p.check);
      expect(grni(await check())).toEqual(['grni', 'jwcb']);
      expect(grni(await check(DAY))).toEqual([]);
    } finally {
      await c.query('begin');
      await c.query('set local session_replication_role = replica');
      await c.query('delete from radcore.journal_lines where entry_id = $1', [entry]);
      await c.query('delete from radcore.journal_entries where id = $1', [entry]);
      await c.query('commit');
      c.release();
    }
    expect(await check()).toEqual({ problems: [] });
  });

  // RAD-95's GDNI piece, folded into RAD-160 (ADR-006 §7): each delivery line's value less what invoices and returns moved.
  it('agrees Goods Delivered Not Invoiced with the delivery lines, delivered and invoiced, and finds a value with no line', async () => {
    const sell = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, seller, randomUUID(), fn);
    const gdni = (r: { problems: { check: string }[] }) => r.problems.filter((p) => p.check.startsWith('gdni')).map((p) => p.check);
    // Documents can't be dated ahead of today, so a past day of its own here.
    const sold = '2026-11-16';
    const delivered = await postedDelivery(sell, su, sold);
    // Delivered, its 61,250.00 waits in GDNI; invoiced, it moves to Cost of Goods Sold: the books agree either way.
    expect(gdni(await check())).toEqual([]);
    await sell(async (ctx) => {
      const { id } = await addInvoice(ctx, { partyId: delivered.partyId, businessDate: sold, notes: null,
        lines: [{ deliveryLineId: delivered.deliveryLineId, qty: q('1') }] });
      await postInvoiceNow(ctx, { id });
    });
    expect(gdni(await check())).toEqual([]);
    // A GDNI value no delivery line holds, written behind the engine's back and dated after the sale: found now, not as at it.
    const entry = randomUUID();
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query('set local session_replication_role = replica');
      await c.query(`insert into radcore.journal_entries (id, number, kind, business_date, source_table, source_id)
        values ($1, $2, 'opening', '2026-11-20', 'files', $3)`, [entry, `T-${tag()}`, randomUUID()]);
      await c.query(`insert into radcore.journal_lines (entry_id, line_no, entry_kind, business_date, account_id, account_control_kind, debit, credit)
        select $1, n, 'opening', '2026-11-20', a.id, a.control_kind, case when n = 1 then 1 else 0 end, case when n = 2 then 1 else 0 end
        from radcore.accounts a join (values ('gdni', 1), ('opening_equity', 2)) k(key, n) on k.key = a.system_key`, [entry]);
      await c.query('commit');
      expect(gdni(await check())).toEqual(['gdni']);
      expect(gdni(await check(sold))).toEqual([]);
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      await c.query('begin');
      await c.query('set local session_replication_role = replica');
      await c.query('delete from radcore.journal_lines where entry_id = $1', [entry]);
      await c.query('delete from radcore.journal_entries where id = $1', [entry]);
      await c.query('commit');
      c.release();
    }
    expect(gdni(await check())).toEqual([]);
  });
});
