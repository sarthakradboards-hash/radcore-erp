// RAD-201 (M7-03; ADR-013 §8) on a real PostgreSQL: an uploaded settlement report. Each row is a payout booked into the bank, the fee as an
// expense, out of the card or Shopify settlements account, once by its reference; a file with a bad row books nothing.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { Settings, type Ctx, type Principal, type Table } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { storeSettlements } from '@radcore/lib-sales';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'accounts', permissions: ['company:write', 'bank:reconcile'] };
const DAY = '2026-11-20';

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the settlement import tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('settlement reports', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), (ctx) => fn({ ...ctx, settings: new Settings([]) }));
  async function sql<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  type Read = Parameters<typeof storeSettlements>[2]['before'];
  const csv = (...rows: string[][]): Read => ({ ok: true, table: { header: ['Reference', 'Date', 'Net', 'Fee'], rows } satisfies Table });
  const ref = () => `S${randomBytes(5).toString('hex')}`;
  /** An import row over a ready file, run by the worker's own function; its state afterwards. */
  const run = async (source: string, before: Read) => {
    const [file] = await sql<{ id: string }>(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      values ('statement', $1, 'report.csv', 'text/csv', 10, 'ready') returning id`, [`statement/${randomUUID()}`]);
    const [imp] = await sql<{ id: string }>('insert into radcore.settlement_imports (source, file_id) values ($1, $2) returning id', [source, file?.id]);
    await as(STAFF, (ctx) => storeSettlements(ctx, { importId: imp?.id ?? '', key: 'k', contentType: 'text/csv' }, { before } as Parameters<typeof storeSettlements>[2]));
    const [r] = await sql<{ status: string; booked: number | null; held: number | null; present: number | null; refusals: { row: number; column: string }[] }>(
      'select status, booked, held, present, refusals from radcore.settlement_imports where id = $1', [imp?.id]);
    return r;
  };
  const payouts = (...ids: string[]) => sql<{ external_id: string; channel: string; status: string; entry_id: string | null }>(
    'select external_id, channel, status, entry_id from radcore.channel_payouts where external_id = any($1) order by external_id', [ids]);

  beforeAll(async () => { await as(STAFF, (ctx) => openFinancialYear(ctx, DAY)); });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  it('books each row of a card machine report into the bank, the fee as an expense, out of Card settlements, once by its reference', async () => {
    const [a, b] = [ref(), ref()];
    expect(await run('card', csv([a, '20-11-2026', '1,980.00', '20.00'], [b, '20-11-2026', '500', '']))).toMatchObject({ status: 'imported', booked: 2, held: 0, present: 0 });
    const [first] = await payouts(a);
    const lines = await sql<{ key: string; debit: string; credit: string }>(`select a.system_key as key, l.debit, l.credit from radcore.journal_lines l
      join radcore.accounts a on a.id = l.account_id where l.entry_id = $1 order by a.system_key`, [first?.entry_id]);
    expect(lines.map((l) => [l.key, l.debit, l.credit])).toEqual([['bank', '1980.00', '0.00'], ['card_fees', '20.00', '0.00'], ['card_settlements', '0.00', '2000.00']]);
    expect(first?.channel).toBe('card');
    // The same report again takes nothing twice.
    expect(await run('card', csv([a, '20-11-2026', '1980', '20']))).toMatchObject({ status: 'imported', booked: 0, present: 1 });
  });

  it('books a store payout report out of Shopify settlements', async () => {
    const a = ref();
    await run('shopify', csv([a, '20-11-2026', '2300', '60']));
    const [p] = await payouts(a);
    const keys = await sql<{ key: string }>('select a.system_key as key from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id where l.entry_id = $1 order by 1', [p?.entry_id]);
    expect([p?.channel, keys.map((k) => k.key)]).toEqual(['shopify', ['bank', 'shopify_fees', 'shopify_settlements']]);
  });

  it('holds a row the books refuse, and refuses a file with a bad row, booking nothing of it', async () => {
    const [old, good, bad] = [ref(), ref(), ref()];
    expect(await run('card', csv([old, '01-01-2019', '100', '0']))).toMatchObject({ status: 'imported', booked: 0, held: 1 });
    expect((await payouts(old))[0]).toMatchObject({ status: 'held', entry_id: null });
    const refused = await run('card', csv([good, '20-11-2026', '100', '0'], [bad, 'not a date', '12x', '0'], [good, '20-11-2026', '5', '0']));
    expect(refused?.status).toBe('refused');
    expect(refused?.refusals.map((r) => [r.row, r.column])).toEqual([[3, 'date'], [3, 'net'], [4, 'reference']]);
    expect(await payouts(good, bad)).toHaveLength(0);
    expect((await run('card', { ok: true, table: { header: ['reference', 'date'], rows: [] } }))?.refusals[0]).toMatchObject({ row: 1, column: 'net, fee' });
    expect((await run('card', { ok: false, message: 'The file isn’t a CSV' }))?.refusals).toEqual([{ row: 0, column: '', message: 'The file isn’t a CSV' }]);
  });
});
