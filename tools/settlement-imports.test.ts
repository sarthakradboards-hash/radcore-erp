// RAD-201 (M7-03; ADR-013 §8) on a real PostgreSQL: an uploaded settlement report. Each row is a payout booked into the bank, the fee as an
// expense, out of the card or Shopify settlements account, once by its reference; a file with a bad row books nothing.
import { randomBytes, randomUUID } from 'node:crypto';
import { matchLines, openFinancialYear, refuseIfAnyMatched, reverseJournalEntry } from '@radcore/lib-accounts';
import { Settings, type Ctx, type Principal, type Table } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { settlementImportsPage, storeSettlements, undoSettlementImportNow } from '@radcore/lib-sales';
import { sql as dsql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rawOf } from '../packages/db/src/tx.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const STAFF: Principal = { kind: 'user', userId: randomUUID(), role: 'accounts', permissions: ['company:write', 'bank:reconcile'] };
const DAY = '2026-11-20';
class RolledBack extends Error {}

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
    return { ...(r as NonNullable<typeof r>), id: imp?.id ?? '' };
  };
  const payouts = (...ids: string[]) => sql<{ external_id: string; channel: string; status: string; entry_id: string | null }>(
    'select external_id, channel, status, entry_id from radcore.channel_payouts where external_id = any($1) order by external_id, channel', [ids]);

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

  // ---- undoing an import as a whole (ADR-013 §8; the architect's ruling on #746)
  const undo = (id: string, reason = 'wrong kind') => as(STAFF, (ctx) => undoSettlementImportNow(ctx, { id, reason }));
  const refusal = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);
  /** What each account's lines of these entries add up to (debit less credit), the originals and their reversals together. */
  const net = (entryIds: (string | null)[]) => sql<{ key: string; n: string }>(`select a.system_key as key, sum(l.debit - l.credit)::text as n from radcore.journal_lines l
    join radcore.accounts a on a.id = l.account_id where l.entry_id = any($1) or l.entry_id in (select id from radcore.journal_entries where reverses_entry_id = any($1)) group by 1 order by 1`, [entryIds]);
  const reversals = async (entryIds: (string | null)[]) => (await sql<{ n: string }>('select count(*)::text n from radcore.journal_entries where reverses_entry_id = any($1)', [entryIds]))[0]?.n;
  const state = async (id: string) => (await sql<{ status: string; reason: string | null }>('select status, undo_reason as reason from radcore.settlement_imports where id = $1', [id]))[0];

  it('refuses a file whose payout is already taken as the other kind, and books nothing of it', async () => {
    const [a, fresh] = [ref(), ref()];
    await run('card', csv([a, '20-11-2026', '700', '10']));
    const wrong = await run('shopify', csv([fresh, '20-11-2026', '5', '0'], [a, '20-11-2026', '700.00', '10']));
    expect(wrong?.status).toBe('refused');
    expect(wrong?.refusals).toEqual([expect.objectContaining({ row: 3, column: 'reference', message: expect.stringContaining('already taken as a card machine settlement') })]);
    expect(await payouts(fresh)).toHaveLength(0);
    // Another amount or day is another payout, not a wrong pick.
    expect(await run('shopify', csv([a, '21-11-2026', '700', '10']))).toMatchObject({ status: 'imported', booked: 1 });
  });

  it('undoes a whole import: every entry reversed, held payouts closed, history kept, the same file importable as the right kind', async () => {
    const [a, b, held] = [ref(), ref(), ref()];
    const imp = await run('card', csv([a, '20-11-2026', '1000', '20'], [b, '20-11-2026', '300', ''], [held, '20-11-2026', '0', '0']));
    expect(imp).toMatchObject({ status: 'imported', booked: 2, held: 1 });
    const of = async (...ids: string[]) => { const all = await payouts(...ids); return ids.map((i) => all.find((p) => p.external_id === i)); };
    const [pa, pb, ph] = await of(a, b, held);
    const entries = [pa?.entry_id ?? null, pb?.entry_id ?? null];
    expect(ph).toMatchObject({ status: 'held' });
    await undo(imp.id, 'It was a Shopify file');
    expect(await state(imp.id)).toEqual({ status: 'undone', reason: 'It was a Shopify file' });
    // Nothing deleted: the payouts are marked, the originals stand, each with one reversal; the books net to nothing.
    expect((await of(a, b, held)).map((p) => [p?.status, p?.entry_id !== null])).toEqual([['undone', true], ['undone', true], ['undone', false]]);
    expect(await reversals(entries)).toBe('2');
    expect((await net(entries)).every((r) => Number(r.n) === 0)).toBe(true);
    // The same file, as the right kind, now books the bank once.
    expect(await run('shopify', csv([a, '20-11-2026', '1000', '20'], [b, '20-11-2026', '300', ''], [held, '20-11-2026', '0', '0']))).toMatchObject({ status: 'imported', booked: 2, held: 1, present: 0 });
    // Both rows of the reference, the undone card one and the shopify one: `payouts` orders by reference only, so not by position.
    expect((await payouts(a)).map((p) => p.channel).sort()).toEqual(['card', 'shopify']);
  });

  it('undoes once: a second undo, and two at the same moment, reverse nothing twice', async () => {
    const a = ref();
    const imp = await run('card', csv([a, '20-11-2026', '50', '1']));
    const [p] = await payouts(a);
    const both = await Promise.all([refusal(undo(imp.id)), refusal(undo(imp.id))]);
    expect(both.toSorted()).toEqual(['ok', 'wrong_status']);
    expect(await reversals([p?.entry_id ?? null])).toBe('1');
    expect(await refusal(undo(imp.id))).toBe('wrong_status');
    expect(await refusal(undo(randomUUID()))).toBe('not_found');
  });

  it('refuses while a bank line of the import is matched on a statement, changing nothing, and works once it is unmatched', async () => {
    const a = ref();
    const imp = await run('card', csv([a, '20-11-2026', '80', '2']));
    const [p] = await payouts(a);
    const [line] = await sql<{ id: string; account_id: string }>(`select l.id, l.account_id from radcore.journal_lines l join radcore.accounts x on x.id = l.account_id
      where l.entry_id = $1 and x.system_key = 'bank'`, [p?.entry_id]);
    // The statement's own 80.00 line, matched to the entry's bank line in one go (a match is checked at commit).
    const [m] = await sql<{ id: string }>(`with f as (insert into radcore.files (kind, store_key, filename, content_type, size, status)
        values ('statement', $3, 'bank.csv', 'text/csv', 10, 'ready') returning id),
      si as (insert into radcore.statement_imports (account_id, file_id, status, new_lines, present_lines) select $2::uuid, f.id, 'imported', 1, 0 from f returning id),
      sl as (insert into radcore.bank_statement_lines (account_id, import_id, row_no, value_date, narration, reference, direction, amount, balance)
        select $2::uuid, si.id, 1, '2026-11-20', 'E2E settlement', $4, 'in', 80, 80 from si returning id),
      m as (insert into radcore.bank_matches (account_id, kind) values ($2, 'manual') returning id),
      x as (insert into radcore.bank_match_statement_lines (match_id, statement_line_id) select m.id, sl.id from m, sl),
      y as (insert into radcore.bank_match_journal_lines (match_id, journal_line_id) select m.id, $1::uuid from m)
      select m.id from m`, [line?.id, line?.account_id, `statement/${randomUUID()}`, ref()]);
    expect(await refusal(undo(imp.id))).toBe('bank_matched');
    expect(await state(imp.id)).toMatchObject({ status: 'imported' });
    expect((await payouts(a))[0]).toMatchObject({ status: 'booked' });
    expect(await reversals([p?.entry_id ?? null])).toBe('0');
    await sql('delete from radcore.bank_match_journal_lines where match_id = $1', [m?.id]); // what unmatching does first
    await sql('delete from radcore.bank_match_statement_lines where match_id = $1', [m?.id]);
    await undo(imp.id);
    expect(await reversals([p?.entry_id ?? null])).toBe('1');
  });

  it('undoes an import whose own day is now in a closed period: the reversal is dated today', async () => {
    const a = ref();
    const imp = await run('card', csv([a, '20-11-2026', '90', '3']));
    const [p] = await payouts(a);
    // Closed over the import's day: the books refuse a posting then, not a reversal dated today. The lock is the company's one,
    // so it is set in the undo's own transaction, which is rolled back (RAD-76): no other file ever sees it. ADR-006 §1's order, as
    // holdPeriod takes it: the company row, then the period lock.
    let seen: { date: string | undefined; today: string | undefined; status: string | undefined } | undefined;
    await runInTransaction(createDatabase(su), WRITE, STAFF, randomUUID(), async (ctx) => {
      await rawOf(ctx.tx).execute(dsql`select id from radcore.company for share`);
      await rawOf(ctx.tx).execute(dsql`update radcore.period_lock set locked_through = '2026-11-30' where id = 1`);
      await undoSettlementImportNow({ ...ctx, settings: new Settings([]) }, { id: imp.id, reason: 'wrong kind' });
      const { rows } = await rawOf(ctx.tx).execute(dsql`select
        (select business_date::text from radcore.journal_entries where reverses_entry_id = ${p?.entry_id}) as date,
        (now() at time zone 'Asia/Kolkata')::date::text as today,
        (select status from radcore.settlement_imports where id = ${imp.id}) as status`) as unknown as { rows: { date: string; today: string; status: string }[] };
      seen = rows[0];
      throw new RolledBack();
    }).catch((e: unknown) => {
      if (!(e instanceof RolledBack)) throw e;
    });
    expect(seen?.date).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(seen?.date).toBe(seen?.today);
    expect(seen?.status).toBe('undone');
  });

  it('refuses to undo an import that was refused or is still queued', async () => {
    const bad = await run('card', csv([ref(), 'not a date', '1', '0']));
    expect(bad?.status).toBe('refused');
    expect(await refusal(undo(bad.id))).toBe('wrong_status');
  });

  it('refuses an amount with more than two decimals by row and column, never rounded', async () => {
    const [ok, odd, fee] = [ref(), ref(), ref()];
    const res = await run('card', csv([ok, '20-11-2026', '100.000', '0'], [odd, '20-11-2026', '100.005', '0'], [fee, '20-11-2026', '100', '1.234']));
    expect(res?.status).toBe('refused');
    expect(res?.refusals.map((r) => [r.row, r.column])).toEqual([[3, 'net'], [4, 'fee']]);
    expect(await payouts(ok, odd, fee)).toHaveLength(0);
  });

  it('lists the imports newest first, with the file name and counts, a page at a time', async () => {
    const first = await run('card', csv([ref(), '20-11-2026', '10', '0']));
    const second = await run('shopify', csv([ref(), '20-11-2026', '11', '0']));
    const page = await as(STAFF, (ctx) => settlementImportsPage(ctx, { filter: {}, limit: 1 }));
    expect(page.items.map((i) => i.id)).toEqual([second.id]);
    expect(page.items[0]).toMatchObject({ source: 'shopify', status: 'imported', booked: 1, held: 0, present: 0, filename: null });
    const more = await as(STAFF, (ctx) => settlementImportsPage(ctx, { filter: {}, limit: 1, after: page.next ?? undefined }));
    expect(more.items.map((i) => i.id)).toEqual([first.id]);
  });

  it('never reports an undo that reversed nothing: an import made before payouts carried their import is refused', async () => {
    const a = ref();
    const imp = await run('card', csv([a, '20-11-2026', '40', '1']));
    await sql('update radcore.channel_payouts set import_id = null where external_id = $1', [a]); // as every payout was before 0184
    const [p] = await payouts(a);
    expect(await refusal(undo(imp.id))).toBe('undo_unavailable');
    expect(await state(imp.id)).toMatchObject({ status: 'imported' });
    expect(await reversals([p?.entry_id ?? null])).toBe('0');
  });

  /** A queued import, to be stored inside a transaction the test holds open. */
  const queued = async (source: string) => {
    const [file] = await sql<{ id: string }>(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      values ('statement', $1, 'report.csv', 'text/csv', 10, 'ready') returning id`, [`statement/${randomUUID()}`]);
    return (await sql<{ id: string }>('insert into radcore.settlement_imports (source, file_id) values ($1, $2) returning id', [source, file?.id]))[0]?.id ?? '';
  };
  const store = (ctx: Ctx, importId: string, before: Read) => storeSettlements(ctx, { importId, key: 'k', contentType: 'text/csv' }, { before } as Parameters<typeof storeSettlements>[2]);
  const pidOf = async (ctx: Ctx) => ((await rawOf(ctx.tx).execute(dsql`select pg_backend_pid() as pid`)) as unknown as { rows: { pid: number }[] }).rows[0]?.pid ?? 0;
  const waiting = async (pid: number) => (await sql<{ w: boolean }>("select wait_event_type = 'Lock' as w from pg_stat_activity where pid = $1", [pid]))[0]?.w === true;
  const gate = () => { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { open, wait }; };

  it('books a file once when two open transactions import it as both kinds: the second waits for the first, then sees the clash', async () => {
    const a = ref();
    const rows = csv([a, '20-11-2026', '60', '2']);
    const [first, second] = [await queued('card'), await queued('shopify')];
    const [held, started] = [gate(), gate()];
    let pid = 0;
    const one = as(STAFF, async (ctx) => { await store(ctx, first, rows); started.open(); await held.wait; });
    await started.wait;
    // Overlapping: the first has booked and not committed, so the second can't see its payout, only wait for its turn.
    const two = as(STAFF, async (ctx) => { pid = await pidOf(ctx); await store(ctx, second, rows); });
    await vi.waitFor(async () => expect(pid !== 0 && await waiting(pid)).toBe(true), { timeout: 10_000 });
    held.open();
    await Promise.all([one, two]);
    const states = await sql<{ status: string }>('select status from radcore.settlement_imports where id = any($1) order by status', [[first, second]]);
    expect(states.map((r) => r.status)).toEqual(['imported', 'refused']);
    expect(await payouts(a)).toHaveLength(1);
  });

  it('a bank match of an import’s entry waits for an undo that holds it, and goes ahead after', async () => {
    const a = ref();
    const imp = await run('card', csv([a, '20-11-2026', '90', '3']));
    const [p] = await payouts(a);
    const [line] = await sql<{ id: string; account_id: string }>(`select l.id, l.account_id from radcore.journal_lines l join radcore.accounts x on x.id = l.account_id
      where l.entry_id = $1 and x.system_key = 'bank'`, [p?.entry_id]);
    const [sl] = await sql<{ id: string }>(`with f as (insert into radcore.files (kind, store_key, filename, content_type, size, status)
        values ('statement', $2, 'bank.csv', 'text/csv', 10, 'ready') returning id),
      si as (insert into radcore.statement_imports (account_id, file_id, status, new_lines, present_lines) select $1::uuid, f.id, 'imported', 1, 0 from f returning id)
      insert into radcore.bank_statement_lines (account_id, import_id, row_no, value_date, narration, reference, direction, amount, balance)
        select $1::uuid, si.id, 1, '2026-11-20', 'E2E settlement', $3, 'in', 90, 90 from si returning id`, [line?.account_id, `statement/${randomUUID()}`, ref()]);
    const [held, checked] = [gate(), gate()];
    let pid = 0;
    // The undo's check, held open (as the undo is between its check and its reversals).
    const check = as(STAFF, async (ctx) => { await refuseIfAnyMatched(ctx, [p?.entry_id ?? '']); checked.open(); await held.wait; });
    await checked.wait;
    const match = as(STAFF, async (ctx) => { pid = await pidOf(ctx); return matchLines(ctx, { statementLineIds: [sl?.id ?? ''], journalLineIds: [line?.id ?? ''] }); });
    await vi.waitFor(async () => expect(pid !== 0 && await waiting(pid)).toBe(true), { timeout: 10_000 });
    held.open();
    await check;
    await match;
    expect(await refusal(undo(imp.id))).toBe('bank_matched'); // the match made after the check is seen by the next undo
  });

  it('leaves a payout closed by hand as it is: it keeps its reference, is counted, and the right file does not book it again', async () => {
    const [a, b] = [ref(), ref()];
    const imp = await run('card', csv([a, '20-11-2026', '100', '1'], [b, '20-11-2026', '0', '0']));
    await sql("update radcore.channel_payouts set status = 'closed', decision_reason = 'booked by hand' where external_id = $1", [b]);
    // As the other kind, the closed row refuses the file, saying it was booked by hand.
    const wrong = await run('shopify', csv([ref(), '20-11-2026', '5', '0'], [b, '20-11-2026', '0', '0']));
    expect(wrong.refusals).toEqual([expect.objectContaining({ row: 3, message: 'Row 3 was booked by hand as a card machine settlement: take it out of the file.' })]);
    expect(await as(STAFF, (ctx) => undoSettlementImportNow(ctx, { id: imp.id, reason: 'wrong kind' }))).toEqual({ leftBookedByHand: 1 });
    expect((await payouts(a, b)).map((r) => [r.external_id === a ? 'a' : 'b', r.status])).toEqual(expect.arrayContaining([['a', 'undone'], ['b', 'closed']]));
    // The right file, with the by-hand row taken out as the message says, books a; b keeps its reference under the first kind.
    expect(await run('shopify', csv([a, '20-11-2026', '100', '1']))).toMatchObject({ status: 'imported', booked: 1, held: 0, present: 0 });
  });

  it('undoes an import that was all repeats, and refuses one whose booked count does not match its payouts', async () => {
    const a = ref();
    await run('card', csv([a, '20-11-2026', '30', '1']));
    const repeat = await run('card', csv([a, '20-11-2026', '30', '1']));
    expect(repeat).toMatchObject({ booked: 0, held: 0, present: 1 });
    expect(await as(STAFF, (ctx) => undoSettlementImportNow(ctx, { id: repeat.id, reason: 'oops' }))).toEqual({ leftBookedByHand: 0 });
    const b = ref();
    const imp = await run('card', csv([b, '20-11-2026', '31', '1']));
    await sql('update radcore.settlement_imports set booked = 2 where id = $1', [imp.id]);
    expect(await refusal(undo(imp.id))).toBe('undo_unavailable');
  });

  it('a manual journal’s reversal takes the entry’s turn: it waits for an undo’s check that holds it, and goes ahead after', async () => {
    const a = ref();
    await run('card', csv([a, '20-11-2026', '45', '1']));
    const [p] = await payouts(a);
    const [held, checked] = [gate(), gate()];
    let pid = 0;
    const check = as(STAFF, async (ctx) => { await refuseIfAnyMatched(ctx, [p?.entry_id ?? '']); checked.open(); await held.wait; });
    await checked.wait;
    const reverse = as(STAFF, async (ctx) => { pid = await pidOf(ctx); return reverseJournalEntry(ctx, { id: p?.entry_id ?? '', businessDate: '2026-11-20', reason: 'E2E: by hand' }); });
    await vi.waitFor(async () => expect(pid !== 0 && await waiting(pid)).toBe(true), { timeout: 10_000 });
    held.open();
    await check;
    await reverse;
    expect(await reversals([p?.entry_id ?? null])).toBe('1');
  });
});
