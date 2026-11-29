// RAD-160 (M5-14; ADR-009 §13; RC-176): each journal report's first page and totals answer in under a second with
// 50,000 journal lines (the plan's p.7 target). The seed: 500 customers; 12,500 invoices of four lines each (Debtors,
// Sales, Cost of Goods Sold, GDNI), each registered as a receivable bill; and 2,500 receipts of two lines into a bank
// account, 55,000 lines over one year, made in the database directly (triggers and foreign keys off for the seed
// alone), as posting them one by one would take minutes. A timing test, as tools/credit-check-timing.test.ts is: it runs
// when RADCORE_TIMING is set, locally, its figures go on the ticket, and it measures with the monotonic clock
// (process.hrtime), a duration, never the run date (RC-156). Its seed has no documents behind it, so it runs in a
// database of its own, dropped when it ends: in the run's shared one, every other file's books check would meet it.
// Stock valuation and the HSN summary read the stock ledger and the sales documents, not the journal; they're timed by
// their own files' seeds when those grow one.
import { randomUUID } from 'node:crypto';
import {
  accountLedger, ageing, balanceSheet, cashBook, dayBook, openFinancialYear, partyLedger, profitAndLoss, profitByBill, profitByCustomer,
  trialBalanceReport,
} from '@radcore/lib-accounts';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SNAPSHOT = { readOnly: true, isolation: 'repeatable read' } as const;
const AS: Principal = { kind: 'user', userId: randomUUID(), permissions: ['reports:read', 'cost:read'] };
// A year no other file posts in.
const FY = '2035-04-01';
const END = '2036-03-31';
const LIMIT_MS = 1000;

/** The file's own database, as a factory (RC-222: no shared `let`), made in beforeAll and dropped in afterAll. */
function ownDatabase() {
  let made: { pool: pg.Pool; su: pg.Pool; db: ReturnType<typeof createDatabase>; drop: () => Promise<void> } | undefined;
  return {
    async open() {
      const fresh = await freshDatabase(adminUrl ?? '');
      const pool = new pg.Pool({ connectionString: fresh.appUrl, max: 2 });
      const su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
      // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
      for (const p of [pool, su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
      made = { pool, su, db: createDatabase(pool), drop: fresh.drop };
    },
    get() {
      if (made === undefined) throw new Error('The database is made in beforeAll');
      return made;
    },
    async close() {
      if (made === undefined) return;
      await made.pool.end();
      await made.su.end();
      await made.drop();
    },
  };
}

describe.skipIf(!adminUrl || !process.env['RADCORE_TIMING'])('the reports at 50,000 journal lines', { timeout: 600_000 }, () => {
  const own = ownDatabase();
  const seeded = new Map<string, string>();
  beforeAll(async () => {
    await own.open();
    await runInTransaction(own.get().db, WRITE, AS, randomUUID(), (ctx) => openFinancialYear(ctx, FY));
    const c = await own.get().su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("set local session_replication_role = 'replica'");
      await c.query(`insert into radcore.parties (name, customer, state_code) select 'Timing party ' || lpad(n::text, 3, '0'), true, '27'
        from generate_series(1, 500) n`);
      const { rows: [bank] } = await c.query<{ id: string }>(`insert into radcore.accounts (name, type, parent_id) select 'Timing bank', 'asset', a.id
        from radcore.accounts a where a.system_key = 'bank' returning id`);
      seeded.set('bank', bank?.id ?? '');
      // 12,500 invoices: Dr Debtors 1,000.00 (a customer in turn), Cr Sales 1,000.00, Dr Cost of Goods Sold 600.00, Cr GDNI 600.00.
      await c.query(`insert into radcore.journal_entries (id, number, kind, business_date, source_table, source_id)
        select md5('inv' || n)::uuid, 'T-INV-' || n, 'invoice', $1::date + (n % 365), 'invoices', md5('invsrc' || n)::uuid
        from generate_series(1, 12500) n`, [FY]);
      await c.query(`with p as (select array_agg(id order by name) a from radcore.parties where name like 'Timing party %'),
          k as (select system_key, id, control_kind from radcore.accounts where system_key in ('debtors', 'sales', 'cogs', 'gdni'))
        insert into radcore.journal_lines (entry_id, line_no, entry_kind, business_date, account_id, account_control_kind, debit, credit, party_id)
        select md5('inv' || n)::uuid, l.no, 'invoice', $1::date + (n % 365), k.id, k.control_kind, l.debit, l.credit,
          case when l.key = 'debtors' then p.a[1 + n % 500] end
        from generate_series(1, 12500) n, p,
          (values (1, 'debtors', 1000, 0), (2, 'sales', 0, 1000), (3, 'cogs', 600, 0), (4, 'gdni', 0, 600)) l(no, key, debit, credit)
          join k on k.system_key = l.key`, [FY]);
      // 2,500 receipts of 500.00 into the bank: Dr the bank, Cr Debtors.
      await c.query(`insert into radcore.journal_entries (id, number, kind, business_date, source_table, source_id)
        select md5('rec' || n)::uuid, 'T-REC-' || n, 'payment_in', $1::date + (n % 365), 'payments', md5('recsrc' || n)::uuid
        from generate_series(1, 2500) n`, [FY]);
      await c.query(`with p as (select array_agg(id order by name) a from radcore.parties where name like 'Timing party %')
        insert into radcore.journal_lines (entry_id, line_no, entry_kind, business_date, account_id, account_control_kind, debit, credit, party_id)
        select md5('rec' || n)::uuid, l.no, 'payment_in', $1::date + (n % 365), a.id, a.control_kind, l.debit, l.credit,
          case when l.no = 2 then p.a[1 + n % 500] end
        from generate_series(1, 2500) n, p, (values (1, 500, 0), (2, 0, 500)) l(no, debit, credit)
          join radcore.accounts a on a.id = case when l.no = 1 then $2::uuid else (select id from radcore.accounts where system_key = 'debtors') end`,
      [FY, bank?.id]);
      await c.query('commit');
      await c.query('analyze radcore.journal_lines');
      await c.query('analyze radcore.journal_entries');
      const { rows: [lines] } = await c.query<{ n: number }>('select count(*)::int n from radcore.journal_lines');
      seeded.set('lines', String(lines?.n ?? 0));
      const { rows: [first] } = await c.query<{ id: string }>("select id from radcore.parties where name = 'Timing party 001'");
      seeded.set('party', first?.id ?? '');
      const { rows: [sales] } = await c.query<{ id: string }>("select id from radcore.accounts where system_key = 'sales'");
      seeded.set('sales', sales?.id ?? '');
    } finally {
      c.release();
    }
  }, 600_000);
  afterAll(() => own.close());

  const read = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(own.get().db, SNAPSHOT, AS, randomUUID(), fn);
  /** The best of three runs' milliseconds, each in its own snapshot as the route reads it: the first warms the cache. */
  const best = async (fn: (ctx: Ctx) => Promise<unknown>) => {
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const start = process.hrtime.bigint();
      await read(fn);
      times.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    return Math.min(...times);
  };

  it('answers each report’s first page and totals in under a second', async () => {
    expect(Number(seeded.get('lines'))).toBeGreaterThanOrEqual(50_000);
    const page = { limit: 50 };
    const range = { from: FY, to: END };
    const timings = {
      trialBalance: await best((ctx) => trialBalanceReport(ctx, { asAt: END })),
      profitAndLoss: await best((ctx) => profitAndLoss(ctx, range)),
      balanceSheet: await best((ctx) => balanceSheet(ctx, { asAt: END })),
      accountLedger: await best((ctx) => accountLedger(ctx, { filter: { accountId: seeded.get('sales') ?? '', ...range }, ...page })),
      partyLedger: await best((ctx) => partyLedger(ctx, { filter: { partyId: seeded.get('party') ?? '', ...range }, ...page })),
      dayBook: await best((ctx) => dayBook(ctx, { filter: range, ...page })),
      cashBook: await best((ctx) => cashBook(ctx, { filter: { accountId: seeded.get('bank') ?? '', ...range }, ...page })),
      ageing: await best((ctx) => ageing(ctx, { filter: { side: 'receivable' }, ...page })),
      profitByBill: await best((ctx) => profitByBill(ctx, { filter: range, ...page })),
      profitByCustomer: await best((ctx) => profitByCustomer(ctx, { filter: range, ...page })),
    };
    // The figures for the ticket (RAD-160), in milliseconds.
    console.info(`reports at ${seeded.get('lines')} journal lines (ms):`, Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)])));
    expect(Object.entries(timings).filter(([, ms]) => ms >= LIMIT_MS)).toEqual([]);
  });

  it('reads the seeded figures whole: every invoice a bill to age, the trial balance level', async () => {
    const tb = await read((ctx) => trialBalanceReport(ctx, { asAt: END }));
    expect(tb.totals.debit).toBe(tb.totals.credit);
    const aged = await read((ctx) => ageing(ctx, { filter: { side: 'receivable' }, limit: 1 }));
    // 12,500 bills of 1,000.00 less 2,500 receipts of 500.00 on no bill: 12,500,000.00 owed, 1,250,000.00 of it not on a bill.
    expect([aged.totals.balance, aged.totals.notOnABill]).toEqual(['11250000.00', '-1250000.00']);
  });
});
