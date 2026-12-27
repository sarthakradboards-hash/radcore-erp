// RAD-237 (ADR-014 §7, ADR-006 F17) on a real PostgreSQL over real HTTP, in a database of its own (one test moves the period
// lock): F17's PF paid over leaves PF Payable at zero; salary TDS is paid the same way and leaves the TDS check agreeing;
// never more than is owed; two payments at once (two connections held at the month's lock) take turns; a closed period refuses;
// a cancel is the payment's own document and mirrors its entry, refused while its bank line is matched; a month with a live
// payment doesn't reopen (also when the reopen and a payment overlap); recording is under payroll:pay with no small-batch rule.
import { randomBytes, randomUUID } from 'node:crypto';
import { cancelGstPaymentNow, openFinancialYear, payGst, tdsPayableFigures } from '@radcore/lib-accounts';
import { cancelGstPayment, recordGstPayment } from '@radcore/lib-accounts/contract';
import { dec } from '@radcore/lib-common';
import type { Money } from '@radcore/lib-common';
import { payOver } from '@radcore/lib-payroll';
import { loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import hr from '../apps/api/src/routes/hr.ts';
import payroll from '../apps/api/src/routes/payroll.ts';
import { principalFor } from '../packages/lib-platform/src/auth/principal.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const config = () => loadConfig(testSettings({ DATABASE_URL: `postgres://radcore:${testPassword()}@127.0.0.1:1/radcore` }), 'api');
const ORIGIN = config().publicOrigin;
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SYSTEM: Principal = { kind: 'system', name: 'test', permissions: [] };
const HR: Principal = { kind: 'user', userId: '00000000-0000-4000-8000-000000000093', permissions: ['employees:read', 'employees:write', 'attendance:write'] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (input: object) => `?input=${encodeURIComponent(JSON.stringify(input))}`;
type Call = (method: string, path: string, body?: object) => Promise<{ status: number; body: Record<string, unknown> }>;
type Due = { scheme: string; month: string; people: number; owed: string; paid: string; left: string };

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the statutory payment tests must run, not skip');
});

describe.skipIf(!adminUrl)('paying over PF, ESIC, PT, LWF and salary TDS', { timeout: 120_000 }, () => {
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  const db = () => made(own.db);
  const asSystem = (sql: string, args: unknown[] = []) => su().query(`with p as (select set_config('app.principal', 'system:test', true)) ${sql}`, args);
  const run = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db(), WRITE, p, randomUUID(), fn);
  async function serve<T>(principal: Principal, fn: (call: Call) => Promise<T>): Promise<T> {
    const app = createApp(config(), { info: () => undefined, error: () => undefined }, { db: db(), authenticate: async () => principal, routes: [...hr, ...payroll] });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      return await fn(async (method, path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      });
    } finally {
      await server.stop();
    }
  }
  async function person(role: 'admin' | 'owner' | 'accounts'): Promise<Principal> {
    const { rows } = await asSystem(`insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, $2, 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), $3 from p returning id`, [`${role}.${tag().toLowerCase()}@example.in`, `Pay ${role}`, role]);
    return (await run(SYSTEM, (ctx) => principalFor(ctx, (rows[0] as { id: string }).id))) ?? SYSTEM;
  }
  async function employee(name: string, from: string): Promise<string> {
    const id = (await serve(HR, (call) => call('POST', '/hr/employees', { code: `SP-${tag()}`, name }))).body['id'] as string;
    await asSystem(`update radcore.employees set work_state = '29' from p where id = $1`, [id]);
    await asSystem(`insert into radcore.salary_history (employee_id, from_date, basic, hra, other_allowances, pf_on_full_basic, status, live_from)
      select $1, $2, '15000.00', '10000.00', '5000.00', false, 'approved', $2 from p`, [id, from]);
    return id;
  }
  const present = (id: string, from: string, to: string) => asSystem(`insert into radcore.attendance_days (employee_id, day, status, source)
    select $1, d::date, 'present', 'hr' from p, generate_series($2::date, $3::date, interval '1 day') d`, [id, from, to]);
  const account = async (key: string) => ((await su().query(`select id from radcore.accounts where system_key = $1`, [key])).rows[0] as { id: string }).id;
  async function approve(call: Call, recordId: string) {
    const pending = (await call('GET', `/approvals/payroll-month${q({ filter: {}, limit: 200 })}`)).body['items'] as { id: string; recordId: string }[];
    const id = pending.find((p) => p.recordId === recordId)?.id ?? '';
    const shown = (await call('GET', `/approvals/payroll-month/${id}${q({ id })}`)).body;
    return call('POST', `/approvals/payroll-month/${id}/decision`, { id, decision: 'approve', versionHash: shown['versionHash'] });
  }
  // A month prepared by one admin and approved by the owner.
  async function approved(month: string, inputs: object[]): Promise<string> {
    const id = await serve(w.maker, async (call) => {
      const made = await call('POST', '/payroll/months', { month, inputs });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      return made.body['id'] as string;
    });
    await serve(w.owner, async (call) => expect((await approve(call, id)).status).toBe(200));
    return id;
  }
  const dues = (p: Principal) => serve(p, async (call) => (await call('GET', `/payroll/statutory-dues${q({})}`)).body['items'] as Due[]);
  const dueOf = async (p: Principal, scheme: string, month: string) => (await dues(p)).find((d) => d.scheme === scheme && d.month === month);
  const payBody = (scheme: string, month: string, amount: string, o: Record<string, unknown> = {}) => ({ scheme, month, accountId: w.bank, businessDate: '2026-04-10',
    challanNumber: `CH${tag()}`, amount, ...o });
  const payOn = (p: Principal, body: object) => serve(p, (call) => call('POST', '/payroll/statutory-payments', body));
  const cancelOn = (p: Principal, id: string, businessDate = '2026-04-12') => serve(p, (call) => call('POST', `/payroll/statutory-payments/${id}/cancel`,
    { id, businessDate, reason: 'Entered wrongly' }));
  // What an account owes for one month: its credits less its debits in the month's payroll entry, the payments made for the month and
  // their mirrors (so the figure is the month's own, whatever the other months hold).
  const net = async (key: string, month: string) => ((await su().query<{ n: string }>(`select coalesce(sum(l.credit - l.debit), 0)::text n from radcore.journal_lines l
    join radcore.accounts a on a.id = l.account_id where a.system_key = $1 and (l.entry_id in (select entry_id from radcore.payroll_months where month = $2)
      or l.entry_id in (select posted_entry_id from radcore.statutory_payments where month = $2 union select cancel_entry_id from radcore.statutory_payments where month = $2))`,
  [key, month])).rows[0] as { n: string }).n;
  const linesOf = async (id: string) => (await su().query<{ key: string; debit: string; credit: string }>(`select a.system_key as key, l.debit, l.credit from radcore.journal_lines l
    join radcore.accounts a on a.id = l.account_id join radcore.statutory_payments s on s.posted_entry_id = l.entry_id where s.id = $1 order by a.system_key`, [id])).rows;
  const leftOf = async (scheme: string, month: string) => (await dueOf(w.payer, scheme, month))?.left ?? '0.00';
  // Pays at the service itself, so a test can hold two at once.
  const payNow = (body: { scheme: 'pf' | 'pt' | 'tds'; month: string; amount: string }) => run(w.payer, (ctx) => payOver(ctx, { accountId: w.bank, businessDate: '2026-04-10',
    challanNumber: `CH${tag()}`, ...body, amount: body.amount as Money }));

  const w = {} as { maker: Principal; owner: Principal; payer: Principal; accounts: Principal; bank: string; april: string; ash: string };

  // A bank line matched to a statement line in one transaction, as a match does: the entry's turn first, the match checked at commit.
  // `hold` runs after the insert, before the commit, so a test can keep the turn the way a match in flight does.
  async function matchLine(lineId: string, hold: () => Promise<void> = async () => undefined): Promise<void> {
    const c = await su().connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query(`select pg_advisory_xact_lock(hashtextextended('bank-match.entry.' || (select entry_id::text from radcore.journal_lines where id = $1), 0))`, [lineId]);
      await c.query(`with f as (insert into radcore.files (kind, store_key, filename, content_type, size, status)
          values ('statement', $3, 'bank.csv', 'text/csv', 10, 'ready') returning id),
        si as (insert into radcore.statement_imports (account_id, file_id, status, new_lines, present_lines) select $2::uuid, f.id, 'imported', 1, 0 from f returning id),
        sl as (insert into radcore.bank_statement_lines (account_id, import_id, row_no, value_date, narration, reference, direction, amount, balance)
          select $2::uuid, si.id, 1, '2026-04-10', 'Challan', $4, 'out', 10, 10 from si returning id),
        m as (insert into radcore.bank_matches (account_id, kind) values ($2, 'manual') returning id),
        x as (insert into radcore.bank_match_statement_lines (match_id, statement_line_id) select m.id, sl.id from m, sl),
        y as (insert into radcore.bank_match_journal_lines (match_id, journal_line_id) select m.id, $1::uuid from m)
        select m.id from m`, [lineId, w.bank, `statement/${randomUUID()}`, tag()]);
      await hold();
      await c.query('commit');
    } finally {
      await c.query('rollback').catch(() => undefined);
      c.release();
    }
  }
  // A cancel racing a match (auditor-4 on #754): the match in flight holds the entry's turn, so the cancel must wait on it (read from
  // pg_locks, not a try-lock), and once the match commits it is refused. Without the turn the cancel finishes first and the line stays matched.
  async function cancelAgainstMatch(entryId: string, cancel: () => Promise<string>): Promise<string> {
    const [line] = (await su().query<{ id: string }>(`select id from radcore.journal_lines where entry_id = $1 and account_id = $2`, [entryId, w.bank])).rows;
    const waiting = async () => ((await su().query<{ n: number }>(`select count(*)::int n from pg_locks l where l.locktype = 'advisory' and not l.granted
      and l.classid::bigint = (hashtextextended('bank-match.entry.' || $1::text, 0) >> 32) & 4294967295
      and l.objid::bigint = hashtextextended('bank-match.entry.' || $1::text, 0) & 4294967295`, [entryId])).rows[0]?.n ?? 0);
    let inside = (): void => undefined;
    const matched = new Promise<void>((r) => { inside = r; });
    let release = (): void => undefined;
    const held = new Promise<void>((r) => { release = r; });
    const matching = matchLine(line?.id ?? '', async () => { inside(); await held; });
    await matched;
    const cancelling = cancel();
    await vi.waitFor(async () => expect(await waiting()).toBe(1), { timeout: 15_000, interval: 50 });
    release();
    await matching;
    return cancelling;
  }

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 8 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 4 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    Object.assign(w, { maker: await person('admin'), owner: await person('owner'), payer: await person('admin'), accounts: await person('accounts') });
    for (const d of ['2026-03-31', '2026-04-30']) await run(SYSTEM, (ctx) => openFinancialYear(ctx, d));
    w.bank = await account('bank');
    // F17's rates: PF 12% on a basic of 15,000 and nothing for EDLI or admin, ESIC out of reach, Karnataka's PT slab of 200 on 30,000;
    // the seeded rows are the labour adviser's to check (D-14), so each is confirmed here.
    await asSystem(`insert into radcore.pf_rates (effective_from, employee_rate, employer_epf_rate, employer_eps_rate, edli_rate, admin_rate, wage_ceiling, confirmed)
      select '2026-03-01', 12, 3.67, 8.33, 0, 0, 15000, true from p`);
    for (const t of ['pf_rates', 'esic_rates', 'pt_slabs', 'lwf_rates']) await asSystem(`update radcore.${t} set confirmed = true from p`);
    await asSystem(`insert into radcore.settings (key, value) select 'hr.rules_confirmed', 'true'::json from p`);
    // March: one person, F17's. April: three, each with the same pay.
    w.ash = await employee('Asha Rao', '2026-01-01');
    await present(w.ash, '2026-03-01', '2026-03-31');
    await approved('2026-03', [{ employeeId: w.ash, tds: '500.00', adjustment: '0' }]);
    const [bela, chitra] = [await employee('Bela B', '2026-04-01'), await employee('Chitra C', '2026-04-01')];
    for (const e of [w.ash, bela, chitra]) await present(e, '2026-04-01', '2026-04-30');
    w.april = await approved('2026-04', [{ employeeId: w.ash, tds: '0', adjustment: '0' }]);
 }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  });

  it('pays F17’s PF over, 3,600.00, and leaves PF Payable at zero; never more than is owed', async () => {
    // F17 less its advance: Dr Salaries 30,000 and Employer PF 1,800; Cr Salaries Payable 27,500, PF 3,600, PT 200 and TDS 500.
    expect(await net('pf_payable', '2026-03')).toBe('3600.00');
    expect(await dueOf(w.payer, 'pf', '2026-03')).toEqual({ scheme: 'pf', month: '2026-03', people: 1, owed: '3600.00', paid: '0.00', left: '3600.00' });
    expect((await payOn(w.payer, payBody('pf', '2026-03', '3600.01'))).body['code']).toBe('over_owed');
    for (const amount of ['', ' ', 'abc', '0', '0.00', '-1']) {
      const bad = await payOn(w.payer, payBody('pf', '2026-03', amount));
      expect([amount, bad.status, bad.body['code']]).toEqual([amount, 400, 'invalid_input']);
    }
    expect((await payOn(w.payer, payBody('pf', '2026-03', '3600.00', { accountId: await account('cash') }))).body['code']).toBe('not_bank_account');
    expect((await payOn(w.payer, payBody('pf', '2026-03', '10.00', { businessDate: '2999-01-01' }))).body['code']).toBe('date_in_future');
    expect((await payOn(w.payer, payBody('esic', '2026-03', '10.00'))).body['code']).toBe('nothing_owed');
    expect((await payOn(w.payer, payBody('pf', '2027-01', '10.00'))).body['code']).toBe('nothing_owed');
    const done = await payOn(w.payer, payBody('pf', '2026-03', '3600.00', { challanNumber: 'TRRN-1' }));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body['number']).toMatch(/^SP\//);
    expect(await linesOf(done.body['id'] as string)).toEqual([{ key: 'bank', debit: '0.00', credit: '3600.00' }, { key: 'pf_payable', debit: '3600.00', credit: '0.00' }]);
    expect(await net('pf_payable', '2026-03')).toBe('0.00');
    expect(await dueOf(w.payer, 'pf', '2026-03')).toMatchObject({ owed: '3600.00', paid: '3600.00', left: '0.00' });
    expect((await payOn(w.payer, payBody('pf', '2026-03', '0.01'))).body['code']).toBe('over_owed');
    // A challan number pays once.
    expect((await payOn(w.payer, payBody('pt', '2026-03', '10.00', { challanNumber: 'TRRN-1' }))).status).toBe(200);
    expect((await payOn(w.payer, payBody('pt', '2026-03', '10.00', { challanNumber: 'TRRN-1' }))).body['code']).toBe('challan_used');
  });

  it('pays the salary TDS over, which a TDS deposit can’t, and the TDS check still agrees', async () => {
    // TDS Payable holds vendor TDS (paid by deposits, the figures' `open`) and salary TDS (paid here): the account's balance is the
    // two, each side owing only its own, so neither pays the other's (ADR-009 §4, ADR-014 §7).
    const balance = async () => ((await su().query<{ n: string }>(`select coalesce(sum(l.credit - l.debit), 0)::text n from radcore.journal_lines l
      join radcore.accounts a on a.id = l.account_id where a.system_key = 'tds_payable'`)).rows[0] as { n: string }).n;
    const agree = async () => {
      const salary = (await dueOf(w.payer, 'tds', '2026-03'))?.left ?? '0.00';
      const { open } = await run(w.payer, (ctx) => tdsPayableFigures(ctx));
      expect(await balance()).toBe(dec(open).plus(salary).toFixed(2));
    };
    expect(await net('tds_payable', '2026-03')).toBe('500.00');
    await agree();
    expect((await payOn(w.payer, payBody('tds', '2026-03', '200.00'))).status).toBe(200);
    await agree();
    const done = await payOn(w.payer, payBody('tds', '2026-03', '300.00'));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await agree();
    expect(await net('tds_payable', '2026-03')).toBe('0.00');
    const figures = await run(w.payer, (ctx) => tdsPayableFigures(ctx));
    expect(figures.books).toBe(figures.open);
  });

  it('shows three or more people’s figures to accounts, who may record them', async () => {
    // Three people hold PF of 3,600 each; accounts has payroll:pay and no pay:read.
    expect(await dueOf(w.accounts, 'pf', '2026-04')).toMatchObject({ people: 3, owed: '10800.00' });
    const done = await payOn(w.accounts, payBody('pt', '2026-04', '10.00'));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await cancelOn(w.payer, done.body['id'] as string)).status).toBe(200);
  });

  it('refuses a payment, and a cancel, in a closed period', async () => {
    const made = await payOn(w.payer, payBody('pt', '2026-04', '10.00'));
    expect(made.status).toBe(200);
    await asSystem(`update radcore.period_lock set locked_through = '2026-06-30' from p where id = 1`);
    try {
      expect((await payOn(w.payer, payBody('pt', '2026-04', '10.00', { businessDate: '2026-06-01' }))).body['code']).toBe('period_locked');
      expect((await cancelOn(w.payer, made.body['id'] as string, '2026-06-02')).body['code']).toBe('period_locked');
    } finally {
      await asSystem(`update radcore.period_lock set locked_through = null from p where id = 1`);
    }
    expect((await cancelOn(w.payer, made.body['id'] as string)).status).toBe(200);
  });

  it('takes two payments at once in turns: both held at the month’s lock, one pays and one is over', async () => {
    // The lock a payment takes first is held by a third connection; both payments queue behind it, then go one after the other.
    const left = await leftOf('pt', '2026-04');
    const amount = dec(left).times('0.6').toFixed(2);
    const holder = await su().connect();
    try {
      await holder.query('begin');
      await holder.query(`select id from radcore.payroll_months where month = '2026-04' for update`);
      const pid = ((await holder.query('select pg_backend_pid() as pid')).rows[0] as { pid: number }).pid;
      const both = [0, 1].map(() => payNow({ scheme: 'pt', month: '2026-04', amount }).then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e)));
      await vi.waitFor(async () => expect(((await su().query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0 and pid <> $1`, [pid])).rows[0] as { n: number }).n).toBe(2),
        { timeout: 15_000, interval: 50 });
      await holder.query('commit');
      expect((await Promise.all(both)).toSorted()).toEqual(['ok', 'over_owed']);
    } finally {
      await holder.query('rollback').catch(() => undefined);
      holder.release();
    }
    expect(await leftOf('pt', '2026-04')).toBe(dec(left).minus(amount).toFixed(2));
  });

  it('a cancel waits for a match in flight and is refused once it commits; the same for a GST payment', async () => {
    const paid = (await payOn(w.payer, payBody('pt', '2026-04', '10.00'))).body['id'] as string;
    const entry = ((await su().query<{ e: string }>(`select posted_entry_id e from radcore.statutory_payments where id = $1`, [paid])).rows[0] as { e: string }).e;
    expect(await cancelAgainstMatch(entry, async () => String((await cancelOn(w.payer, paid)).body['code']))).toBe('bank_matched');
    const d = String(randomBytes(8).readBigUInt64BE() % 10n ** 14n).padStart(14, '0');
    const gst = await run(w.payer, (ctx) => payGst(ctx, recordGstPayment.input.parse({ businessDate: '2026-04-10', cpin: d, cin: `${d}SBIN`, accountId: w.bank,
      igst: '0', cgst: '10', sgst: '0', cess: '0' })));
    const gstEntry = ((await su().query<{ e: string }>(`select posted_entry_id e from radcore.gst_payments where id = $1`, [gst.id])).rows[0] as { e: string }).e;
    expect(await cancelAgainstMatch(gstEntry, () => run(w.payer, (ctx) => cancelGstPaymentNow(ctx, cancelGstPayment.input.parse({ id: gst.id, businessDate: '2026-04-12',
      reason: 'Entered twice' }))).then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e)))).toBe('bank_matched');
  });

  it('cancels by its own document and gives the owed figure back; refused while its bank line is matched', async () => {
    const before = await leftOf('pt', '2026-04');
    const paid = (await payOn(w.payer, payBody('pt', '2026-04', '10.00'))).body['id'] as string;
    expect(await leftOf('pt', '2026-04')).toBe(dec(before).minus('10.00').toFixed(2));
    // Mirrored on its own day or later, never before it.
    expect((await cancelOn(w.payer, paid, '2026-04-09')).body['code']).toBe('date_before_source');
    // Its bank line, matched to the bank's own statement line in one go (a match is checked at commit).
    const [line] = (await su().query<{ id: string }>(`select l.id from radcore.journal_lines l join radcore.statutory_payments s on s.posted_entry_id = l.entry_id
      where s.id = $1 and l.account_id = $2`, [paid, w.bank])).rows;
    await matchLine(line?.id ?? '');
    expect((await cancelOn(w.payer, paid)).body['code']).toBe('bank_matched');
    expect(await leftOf('pt', '2026-04')).toBe(dec(before).minus('10.00').toFixed(2));
    // An unmatched one cancels: its entry is mirrored, the payment marked, and a second cancel is refused.
    const other = (await payOn(w.payer, payBody('pt', '2026-04', '20.00'))).body['id'] as string;
    expect((await cancelOn(w.payer, other)).status).toBe(200);
    expect((await cancelOn(w.payer, other)).body['code']).toBe('not_posted');
    const row = (await su().query<{ cancelled_at: Date | null; cancel_entry_id: string | null }>(`select cancelled_at, cancel_entry_id from radcore.statutory_payments where id = $1`, [other])).rows[0];
    expect([row?.cancelled_at !== null, row?.cancel_entry_id !== null]).toEqual([true, true]);
    expect(await linesOf(other)).toHaveLength(2);
    expect(await leftOf('pt', '2026-04')).toBe(dec(before).minus('10.00').toFixed(2));
  });

  it('a reopen and a payment at the same moment, either first: never a reopened month with a payment over it', async () => {
    await present(w.ash, '2026-05-01', '2026-06-30');
    const round = async (month: string, reopenFirst: boolean) => {
      const id = await approved(month, [{ employeeId: w.ash, tds: '0', adjustment: '0' }]);
      const holder = await su().connect();
      try {
        await holder.query('begin');
        await holder.query(`select id from radcore.payroll_months where month = $1 for update`, [month]);
        const pid = ((await holder.query('select pg_backend_pid() as pid')).rows[0] as { pid: number }).pid;
        const blocked = async (n: number) => vi.waitFor(async () => expect(((await su().query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0 and pid <> $1`, [pid])).rows[0] as { n: number }).n).toBe(n), { timeout: 15_000, interval: 50 });
        const code = (e: unknown) => (e as { code?: string }).code ?? String(e);
        const reopen = () => serve(w.owner, (call) => call('POST', `/payroll/months/${id}/reopen`, { id, reason: 'Wrong TDS' })).then((r) => String(r.body['code'] ?? 'ok'), code);
        const pay = () => payNow({ scheme: 'pf', month, amount: '10.00' }).then(() => 'ok', code);
        const first = (reopenFirst ? reopen : pay)();
        await blocked(1);
        const second = (reopenFirst ? pay : reopen)();
        await blocked(2);
        await holder.query('commit');
        return { reopen: reopenFirst ? await first : await second, pay: reopenFirst ? await second : await first };
      } finally {
        await holder.query('rollback').catch(() => undefined);
        holder.release();
      }
    };
    expect(await round('2026-05', true)).toEqual({ reopen: 'ok', pay: 'nothing_owed' });
    expect(await round('2026-06', false)).toEqual({ reopen: 'statutory_paid', pay: 'ok' });
  });

  it('keeps a month with a live payment from reopening', async () => {
    const made = await payOn(w.payer, payBody('pf', '2026-04', '10.00'));
    expect(made.status).toBe(200);
    await serve(w.owner, async (call) => expect((await call('POST', `/payroll/months/${w.april}/reopen`, { id: w.april, reason: 'Wrong TDS' })).body['code']).toBe('statutory_paid'));
  });
});
