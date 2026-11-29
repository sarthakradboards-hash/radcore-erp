// RAD-160 (M5-14; ADR-009 §13; ADR-005 §7a) on PostgreSQL 16: the receivables ageing, each party's open bills by days
// past due and what isn't on a bill, added up in the database (v_open_bills). As tools/collect.test.ts does, a fixture
// invoice table, made as the owner and registered as a receivable charge, stands in for lib-sales' invoices. The
// ageing is counted from today, a day the test fakes (Date only), so the run date decides nothing (RC-156). In a
// database of its own (RAD-79's freshDatabase), dropped when it ends: its side totals then hold only its own parties,
// and its fixture tables never meet the shared database's ownership checks (auditor-2 on #523).
import { randomUUID } from 'node:crypto';
import { ageing, allocatePayment, openFinancialYear, postEntry, recordPayment } from '@radcore/lib-accounts';
import { dec, moneyString } from '@radcore/lib-common';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const CLERK: Principal = { kind: 'user', userId: randomUUID(), permissions: ['payments:write'] };
const INVOICES = 't_ageing_invoices';
const BILLS = 't_ageing_bills';
const m = (s: string) => moneyString().parse(s);

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the ageing tests must run, not skip');
});

describe.skipIf(!adminUrl)('the ageing', { timeout: 120_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll), as delivered-left's.
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  const run = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), { readOnly: false, isolation: 'read committed' }, CLERK, randomUUID(), fn);
  const read = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), { readOnly: true, isolation: 'repeatable read' }, CLERK, randomUUID(), fn);
  async function owner<T extends pg.QueryResultRow>(text: string, values: unknown[] = [], role?: string): Promise<T[]> {
    const c = await su().connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      if (role !== undefined) await c.query(`set local role ${role}`);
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
  const bank = async () => (await su().query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
  /** An invoice of `total` to the party, dated `on`: its fixture row, and its entry, Dr Debtors, Cr Sales. */
  const invoice = async (partyId: string, on: string, total: string) => {
    const [row] = await owner<{ id: string }>(`insert into radcore.${INVOICES} (party_id, status, total, business_date) values ($1, 'posted', $2, $3)
      returning id`, [partyId, total, on]);
    const id = row?.id ?? '';
    await run((ctx) => postEntry(ctx, { kind: 'invoice', businessDate: on, source: { table: INVOICES, id },
      lines: [{ account: { system: 'debtors' }, partyId, debit: m(total) }, { account: { system: 'sales' }, credit: m(total) }] }));
    return id;
  };
  const receipt = async (partyId: string, on: string, amount: string) =>
    (await run(async (ctx) => recordPayment(ctx, { kind: 'receipt', partyId, businessDate: on, amount: m(amount), accountId: await bank() }))).id;

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    await run((ctx) => openFinancialYear(ctx, '2026-04-10'));
    await owner(`create table radcore.${INVOICES} (id uuid primary key default gen_random_uuid(), party_id uuid not null, status text not null,
      total numeric(18,2) not null, business_date date not null,
      created_at timestamptz not null default now(), created_by text not null default 'system:test',
      updated_at timestamptz not null default now(), updated_by text not null default 'system:test')`, [], 'radcore_owner');
    await owner(`select radcore.audit_attach('${INVOICES}', keep => array['party_id', 'status', 'total', 'business_date'])`);
    await owner(`grant select, insert, update on radcore.${INVOICES} to radcore_app`);
    await owner(`create trigger guard_applied_cancel before update of status on radcore.${INVOICES}
      for each row execute function radcore.guard_applied_cancel()`);
    await owner(`insert into radcore.allocatable_documents (document_table, side, kind) values ('${INVOICES}', 'receivable', 'charge')`);
    // A supplier's bill the same way, registered as a payable charge (auditor-2 on #491: the payables side).
    await owner(`create table radcore.${BILLS} (id uuid primary key default gen_random_uuid(), party_id uuid not null, status text not null,
      total numeric(18,2) not null, business_date date not null,
      created_at timestamptz not null default now(), created_by text not null default 'system:test',
      updated_at timestamptz not null default now(), updated_by text not null default 'system:test')`, [], 'radcore_owner');
    await owner(`select radcore.audit_attach('${BILLS}', keep => array['party_id', 'status', 'total', 'business_date'])`);
    await owner(`grant select, insert, update on radcore.${BILLS} to radcore_app`);
    await owner(`create trigger guard_applied_cancel before update of status on radcore.${BILLS}
      for each row execute function radcore.guard_applied_cancel()`);
    await owner(`insert into radcore.allocatable_documents (document_table, side, kind) values ('${BILLS}', 'payable', 'charge')`);
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('splits a party’s open bills by days past due, with an unapplied receipt not on a bill, and totals that add up', async () => {
    const [p] = await owner<{ id: string }>(`insert into radcore.parties (name, customer, state_code, credit_days) values ($1, true, '27', 0)
      returning id`, [`Ageing party ${randomUUID()}`]);
    const party = p?.id ?? '';
    // 100.00 billed on 10 April with 40.00 of it paid, 50.00 billed on 12 November, and an advance of 30.00 on no bill.
    const april = await invoice(party, '2026-04-10', '100.00');
    await invoice(party, '2026-11-12', '50.00');
    await receipt(party, '2026-11-12', '30.00');
    const paid = await receipt(party, '2026-11-12', '40.00');
    await run((ctx) => allocatePayment(ctx, { id: paid, businessDate: '2026-11-12', lines: [{ documentTable: INVOICES, documentId: april,
      amount: m('40.00') }] }));
    // Today is 30 November: the ageing counts from it, and a day before it is refused, since each bill's open amount is
    // today's (auditor-2 on #491).
    vi.useFakeTimers({ now: new Date('2026-11-30T06:00:00Z'), toFake: ['Date'] });
    const pages: Awaited<ReturnType<typeof ageing>>[] = [];
    try {
      for (let after: string | null = null, i = 0; i === 0 || (after !== null && i < 100); i++) {
        const from: string | null = after;
        const page: Awaited<ReturnType<typeof ageing>> = await read((ctx) => ageing(ctx, { filter: { side: 'receivable' }, limit: 100,
          ...(from === null ? {} : { after: from }) }));
        pages.push(page);
        after = page.next;
      }
      await expect(read((ctx) => ageing(ctx, { filter: { side: 'receivable', on: '2026-11-29' }, limit: 1 }))).rejects.toMatchObject({ code: 'ageing_in_past' });
      expect((await read((ctx) => ageing(ctx, { filter: { side: 'receivable', on: '2026-11-30' }, limit: 1 }))).on).toBe('2026-11-30');
    } finally {
      vi.useRealTimers();
    }
    expect(pages[0]?.on).toBe('2026-11-30');
    // As at 30 November the April bill is 234 days past due and the November one 18.
    expect(pages.flatMap((x) => x.items).find((r) => r.partyId === party)).toEqual({ partyId: party, name: expect.any(String), balance: '80.00',
      notDue: '0.00', days1to30: '50.00', days31to60: '0.00', days61to90: '0.00', over90: '60.00', notOnABill: '-30.00' });
    // The side's totals add up the same way: what isn't on a bill is the balance less the open bills.
    const t = pages[0]?.totals;
    const onBills = ['notDue', 'days1to30', 'days31to60', 'days61to90', 'over90'] as const;
    expect(dec(t?.balance ?? '0').minus(onBills.reduce((s, b) => s.plus(dec(t?.[b] ?? '0')), dec('0'))).toFixed(2)).toBe(t?.notOnABill);
  });

  /** Every page of a side's ageing as at 30 November, in one snapshot, so its rows and totals are the same moment's. */
  const wholeSide = async (side: 'receivable' | 'payable') => {
    vi.useFakeTimers({ now: new Date('2026-11-30T06:00:00Z'), toFake: ['Date'] });
    try {
      return await read(async (ctx) => {
        const pages: Awaited<ReturnType<typeof ageing>>[] = [];
        for (let after: string | null = null, i = 0; i === 0 || (after !== null && i < 200); i++) {
          const from: string | null = after;
          const page: Awaited<ReturnType<typeof ageing>> = await ageing(ctx, { filter: { side }, limit: 200, ...(from === null ? {} : { after: from }) });
          pages.push(page);
          after = page.next;
        }
        return { items: pages.flatMap((x) => x.items), totals: pages[0]?.totals };
      });
    } finally {
      vi.useRealTimers();
    }
  };
  const COLUMNS = ['balance', 'notDue', 'days1to30', 'days31to60', 'days61to90', 'over90', 'notOnABill'] as const;
  const addsUp = (side: Awaited<ReturnType<typeof wholeSide>>) => COLUMNS.map((c) => [c, side.items.reduce((t, r) => t.plus(dec(r[c])), dec('0')).toFixed(2)]);

  // auditor-2 on #491: a party whose overdue bill an unapplied receipt offsets nets to nothing, yet is listed, so every
  // column of the rows adds up to the totals.
  it('lists a party with an open bill whatever its balance, and its rows add up to the side’s totals', async () => {
    const [p] = await owner<{ id: string }>(`insert into radcore.parties (name, customer, state_code, credit_days) values ($1, true, '27', 0)
      returning id`, [`Ageing level ${randomUUID()}`]);
    const party = p?.id ?? '';
    await invoice(party, '2026-11-12', '50.00');
    await receipt(party, '2026-11-12', '50.00');
    const side = await wholeSide('receivable');
    expect(side.items.find((r) => r.partyId === party)).toMatchObject({ balance: '0.00', days1to30: '50.00', notOnABill: '-50.00' });
    expect(addsUp(side)).toEqual(COLUMNS.map((c) => [c, side.totals?.[c]]));
  });

  it('ages a supplier’s bill on the payables side, what’s owed to them on Creditors', async () => {
    const [p] = await owner<{ id: string }>(`insert into radcore.parties (name, supplier, state_code, credit_days) values ($1, true, '27', 0)
      returning id`, [`Ageing supplier ${randomUUID()}`]);
    const party = p?.id ?? '';
    const [row] = await owner<{ id: string }>(`insert into radcore.${BILLS} (party_id, status, total, business_date) values ($1, 'posted', 70, '2026-11-12')
      returning id`, [party]);
    const [cost] = await owner<{ id: string }>("insert into radcore.accounts (name, type) values ($1, 'expense') returning id", [`Ageing cost ${randomUUID()}`]);
    await run((ctx) => postEntry(ctx, { kind: 'purchase_bill', businessDate: '2026-11-12', source: { table: BILLS, id: row?.id ?? '' },
      lines: [{ account: { id: cost?.id ?? '' }, debit: m('70.00') }, { account: { system: 'creditors' }, partyId: party, credit: m('70.00') }] }));
    const side = await wholeSide('payable');
    expect(side.items.find((r) => r.partyId === party)).toMatchObject({ balance: '70.00', days1to30: '70.00', notOnABill: '0.00' });
    expect(addsUp(side)).toEqual(COLUMNS.map((c) => [c, side.totals?.[c]]));
  });
});
