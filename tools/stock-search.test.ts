// RAD-260 (ADR-001 §7a; the architect's rule on RAD-257) on a real PostgreSQL: transfers, stock counts and adjustments
// are searched by number or a place's name, and by date, over the whole list, within the reader's scope.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addAdjustment, addCategory, addCount, addItem, addPlace, addTransfer, listAdjustmentsPage, listCountsPage, listTransfersPage,
} from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['stock:read', 'stock:move', 'stock:count', 'items:write', 'locations:write', 'cost:read'];
const person = (ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the stock search tests must run, not skip');
});

describe.skipIf(!url)('searching the stock lists', { timeout: 120_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
  });
  const staff = person();
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  type Page = (ctx: Ctx, input: { filter: Record<string, unknown>; limit: number; after?: string }) => Promise<{ items: { id: string }[]; next: string | null }>;
  /** Every id a filtered list gives, one a page, following `next` to the end. */
  const all = async (page: Page, filter: Record<string, unknown>, as: Principal = staff) => {
    const ids: string[] = [];
    let after: string | null = null;
    do {
      const got: Awaited<ReturnType<Page>> = await run((ctx) => page(ctx, { filter, limit: 1, ...(after === null ? {} : { after }) }), as);
      ids.push(...got.items.map((r) => r.id));
      after = got.next;
    } while (after !== null);
    return ids;
  };

  /** An item with stock at `from`, in one batch, and two more places. */
  const places = () => run(async (ctx) => {
    await openFinancialYear(ctx, DATE);
    const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
    const { id: itemId } = await addItem(ctx, { sku: `S-${tag()}`, name: 'Scooter', categoryId, hsn: '8711', unit: 'NOS', barcode: null, serialised: false,
      hasChassis: false, purchasePrice: unitPriceString().parse('1') });
    const place = async (kind: 'stores' | 'store') => {
      const name = `Search ${tag()}`;
      return { name, id: (await addPlace(ctx, { code: `L${tag()}`, name, kind, partyId: null })).id };
    };
    const [from, wanted, other] = [await place('stores'), await place('store'), await place('store')];
    await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
      ins: [{ itemId, locationId: from.id, qty: q('10'), rate: unitPriceString().parse('1'), batches: [{ batchNo: 'B1', qty: q('10') }] }] });
    return { itemId, from, wanted, other };
  });
  // The batch, read once the stock has committed.
  const setup = async () => {
    const at = await places();
    const { rows } = await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1', [at.itemId]);
    return { ...at, batchId: rows[0]?.id ?? '' };
  };

  it('finds a transfer past the first page by number or either place, by date, and not for someone who sees only their own', async () => {
    const at = await setup();
    const send = (toId: string) => run((ctx) => addTransfer(ctx, { fromId: at.from.id, toId, businessDate: DATE, reason: 'Test',
      lines: [{ itemId: at.itemId, qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }] }));
    // The wanted one first: newest first, the two after it fill the pages before it.
    const target = await send(at.wanted.id);
    const newer = [await send(at.other.id), await send(at.other.id)];
    const found = (filter: Record<string, unknown>, as?: Principal) => all(listTransfersPage, filter, as);
    expect(await found({ search: at.wanted.name.toLowerCase() })).toEqual([target.id]);
    expect(await found({ search: target.number })).toEqual([target.id]);
    expect(await found({ search: at.from.name })).toEqual([newer[1]?.id, newer[0]?.id, target.id]);
    expect(await found({ search: at.wanted.name, dates: { from: DATE, to: DATE } })).toEqual([target.id]);
    expect(await found({ search: at.wanted.name, dates: { to: '2026-11-01' } })).toEqual([]);
    expect(await found({ search: at.wanted.name }, person(['stock:read']))).toEqual([]);
  });

  it('finds a draft count and adjustment by their place, and not for someone who sees only their own', async () => {
    const at = await setup();
    const counted = async (locationId: string) => (await run((ctx) => addCount(ctx, { locationId, countedAt: `${DATE}T06:00:00.000Z`, businessDate: DATE,
      reason: 'Month end', lines: [{ itemId: at.itemId, batchId: at.batchId, qty: q('1'), serials: [] }] }))).id;
    const adjusted = async (locationId: string) => (await run((ctx) => addAdjustment(ctx, { locationId, businessDate: DATE, reason: 'Test',
      lines: [{ itemId: at.itemId, direction: 'in', qty: q('1'), condition: null, batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }] }))).id;
    for (const [make, page] of [[counted, listCountsPage], [adjusted, listAdjustmentsPage]] as const) {
      const target = await make(at.wanted.id);
      await make(at.other.id);
      expect(await all(page, { search: at.wanted.name })).toEqual([target]);
      expect(await all(page, { search: at.wanted.name, dates: { from: '2026-11-16' } })).toEqual([]);
      expect(await all(page, { search: at.wanted.name }, person(['stock:read']))).toEqual([]);
    }
  });
});
