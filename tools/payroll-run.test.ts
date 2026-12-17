// RAD-216 (ADR-014 §6, §7, D-20) on a real PostgreSQL over real HTTP: a month is prepared by one admin, approved by the
// owner and paid by a third person; every figure is exact (a mid-month raise, an unpaid leave day, an adjustment, TDS and
// an advance); the entry balances; a closed month changes nothing; reopening reverses it; a paid month never reopens; and
// a payment can't show one person's pay without pay:read. Dates are fixed and past.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { loadConfig, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import hr from '../apps/api/src/routes/hr.ts';
import payroll from '../apps/api/src/routes/payroll.ts';
import { principalFor } from '../packages/lib-platform/src/auth/principal.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ DATABASE_URL: `postgres://radcore:${testPassword()}@127.0.0.1:1/radcore` }), 'api');
const ORIGIN = config().publicOrigin;
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SYSTEM: Principal = { kind: 'system', name: 'test', permissions: [] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const HR: Principal = { kind: 'user', userId: '00000000-0000-4000-8000-000000000093', permissions: ['employees:read', 'employees:write', 'attendance:write'] };
const q = (input: object) => `?input=${encodeURIComponent(JSON.stringify(input))}`;
type Call = (method: string, path: string, body?: object) => Promise<{ status: number; body: Record<string, unknown> }>;
type Slip = { id: string; employeeId: string; paidDays: string; basic: string; hra: string; adjustment: string; tds: string; advanceRecovered: string; net: string } & Record<'pfEmployee' | 'pfEps' | 'pfEpf' | 'pfEdli' | 'pfAdmin' | 'esicEmployee' | 'esicEmployer' | 'pt' | 'lwfEmployee', string>;

describe.skipIf(!url || !superUrl)('the payroll month', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  async function serve<T>(principal: Principal, fn: (call: Call) => Promise<T>): Promise<T> {
    const app = createApp(config(), { info: () => undefined, error: () => undefined }, { db, authenticate: async () => principal, routes: [...hr, ...payroll] });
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
  const asSystem = (sql: string, args: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${sql}`, args);
  // Earlier payroll people leave the months; other test files' employees stay untouched (they run beside this one).
  const quiet = () => asSystem(`update radcore.employees set active = false from p where id in (select employee_id from radcore.salary_history where from_date < '2026-01-01')`);
  async function person(role: 'admin' | 'owner' | 'accounts' | 'hr'): Promise<{ principal: Principal; id: string }> {
    const { rows } = await asSystem(`insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, $2, 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), $3 from p returning id`, [`${role}.${tag().toLowerCase()}@example.in`, `Pay ${role}`, role]);
    const id = (rows[0] as { id: string }).id;
    return { principal: (await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, id))) ?? SYSTEM, id };
  }
  async function employee(name: string, salary: [string, string, string, string][]): Promise<string> {
    const id = (await serve(HR, (call) => call('POST', '/hr/employees', { code: `PR-${tag()}`, name }))).body['id'] as string;
    await asSystem(`update radcore.employees set work_state = '07' from p where id = $1`, [id]);
    for (const [from, basic, hra, other] of salary) {
      await asSystem(`insert into radcore.salary_history (employee_id, from_date, basic, hra, other_allowances, pf_on_full_basic, status, live_from)
        select $1, $2, $3, $4, $5, false, 'approved', $2 from p`, [id, from, basic, hra, other]);
    }
    return id;
  }
  const presentAll = (id: string, from: string, to: string, except: string[] = []) => asSystem(`insert into radcore.attendance_days (employee_id, day, status, source)
    select $1, d::date, 'present', 'hr' from p, generate_series($2::date, $3::date, interval '1 day') d where d::date::text <> all($4::text[])`, [id, from, to, except]);
  const mark = (id: string, day: string, status: string, unpaid = 0) => asSystem(`insert into radcore.attendance_days (employee_id, day, status, source, unpaid_halves)
    select $1, $2, $3, 'hr', $4 from p`, [id, day, status, unpaid]);
  const setting = (key: string, value: string) => asSystem(`insert into radcore.settings (key, value) select $1, $2::json from p on conflict (key) do update set value = excluded.value`, [key, value]);
  // These months' figures are worked by hand without statutory deductions: from June 2025 a zero-rate row is in force, in a state with no
  // professional tax or LWF rows. (The statutory tests have their own months before June.) Confirming is the labour adviser's check.
  const zeroRates = (confirmed: boolean) => asSystem(`insert into radcore.pf_rates (effective_from, employee_rate, employer_epf_rate, employer_eps_rate, edli_rate, admin_rate, wage_ceiling, confirmed)
    select '2025-06-01', 0, 0, 0, 0, 0, 0, $1 from p on conflict (effective_from) do update set confirmed = excluded.confirmed`, [confirmed])
    // Delhi levies neither professional tax nor LWF here: a confirmed row of 0 says a person checked, which is not the same as no row.
    .then(() => asSystem(`insert into radcore.pt_slabs (state, effective_from, gross_from, gross_to, amount, confirmed) select '07', '2000-04-01', 0, null, 0, $1 from p
      on conflict (state, effective_from, gross_from) do update set confirmed = excluded.confirmed`, [confirmed]))
    .then(() => asSystem(`insert into radcore.lwf_rates (state, effective_from, employee_amount, employer_amount, months, confirmed) select '07', '2000-04-01', 0, 0, '12', $1 from p
      on conflict (state, effective_from) do update set confirmed = excluded.confirmed`, [confirmed]))
    .then(() => asSystem(`insert into radcore.esic_rates (effective_from, employee_rate, employer_rate, wage_limit, confirmed) select '2025-06-01', 0, 0, 0, $1 from p
      on conflict (effective_from) do update set confirmed = excluded.confirmed`, [confirmed]));
  const confirmRules = async () => { await setting('hr.rules_confirmed', 'true'); await zeroRates(true); };
  const cash = async () => ((await su.query(`select id from radcore.accounts where system_key = 'cash'`)).rows[0] as { id: string }).id;
  const lines = async (source: string, id: string) => (await su.query<{ key: string; debit: string; credit: string }>(
    `select a.system_key as key, l.debit, l.credit from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id
     join radcore.journal_entries e on e.id = l.entry_id where e.source_table = $1 and e.source_id = $2 and e.reverses_entry_id is null order by a.system_key`, [source, id])).rows;
  // The lines of the month's entry now in force (a reopen reverses one and approving posts another).
  const linesOf = async (month: string) => (await su.query<{ key: string; debit: string; credit: string }>(
    `select a.system_key as key, l.debit, l.credit from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id
     join radcore.payroll_months m on m.entry_id = l.entry_id where m.id = $1 order by a.system_key`, [month])).rows;
  const slipsOf = async (call: Call, id: string) => (await call('GET', `/payroll/months/${id}${q({ id })}`)).body['payslips'] as Slip[];
  const monthsList = async (call: Call) => (await call('GET', `/payroll/months${q({})}`)).body['items'] as { month: string; status: string; count: number; unpaidCount: number; total: string | null; unpaidTotal: string | null }[];
  const payIt = (call: Call, month: string, body: object) => call('POST', `/payroll/months/${month}/payments`, { id: month, ...body });
  async function approve(call: Call, recordId: string) {
    const pending = (await call('GET', `/approvals/payroll-month${q({ filter: {}, limit: 200 })}`)).body['items'] as { id: string; recordId: string }[];
    const id = pending.find((p) => p.recordId === recordId)?.id ?? '';
    const shown = (await call('GET', `/approvals/payroll-month/${id}${q({ id })}`)).body;
    return call('POST', `/approvals/payroll-month/${id}/decision`, { id, decision: 'approve', versionHash: shown['versionHash'] });
  }
  const books = async () => {
    await zeroRates(false);
    await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => openFinancialYear(ctx, '2025-08-31'));
    const today = ((await su.query<{ d: string }>('select current_date::text as d')).rows[0] as { d: string }).d;
    await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => openFinancialYear(ctx, today));
  };

  it('works out every figure exactly, approves by a second person, pays by a third, and closes the month', async () => {
    await quiet();
    await books();
    const [maker, owner, payer, accounts] = [await person('admin'), await person('owner'), await person('admin'), await person('accounts')];
    // A: 31,000 a month, present all 31 days. B: 15,500 + 3,100, absent on the 12th. C: 31,000, then 62,000 from the 16th,
    // an unpaid leave day on the 20th and an unpaid half on the 21st, and an advance of 1,000 recovered 400 a month.
    const a = await employee('Asha A', [['2025-04-01', '31000.00', '0.00', '0.00']]);
    const b = await employee('Bela B', [['2025-04-01', '15500.00', '3100.00', '0.00']]);
    const c = await employee('Chitra C', [['2025-06-01', '31000.00', '0.00', '0.00'], ['2025-08-16', '62000.00', '0.00', '0.00']]);
    await presentAll(a, '2025-08-01', '2025-08-31');
    await presentAll(b, '2025-08-01', '2025-08-31', ['2025-08-12']);
    await presentAll(c, '2025-08-01', '2025-08-31', ['2025-08-20', '2025-08-21']);
    await mark(c, '2025-08-20', 'leave', 2);
    await mark(c, '2025-08-21', 'leave', 1);
    await asSystem(`insert into radcore.salary_advances (employee_id, given_on, amount, per_month, entry_id) select $1, '2025-07-15', '1000.00', '400.00', $2 from p`, [c, randomUUID()]);
    await confirmRules();

    const month = await serve(maker.principal, async (call) => {
      expect((await call('POST', '/payroll/months', { month: '2999-01' })).body['code']).toBe('month_not_ended');
      const bad = await call('POST', '/payroll/months', { month: '2025-08', inputs: [{ employeeId: b, tds: '0', adjustment: '500.00' }] });
      expect(bad.body['code']).toBe('reason_needed');
      const made = await call('POST', '/payroll/months', { month: '2025-08', inputs: [{ employeeId: a, tds: '100.00', adjustment: '0' },
        { employeeId: b, tds: '0', adjustment: '500.00', reason: 'Festival gift' }] });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      expect(made.body['count']).toBe(3);
      const id = made.body['id'] as string;
      const rows = await slipsOf(call, id);
      const of = (emp: string) => rows.find((r) => r.employeeId === emp);
      expect([of(a)?.paidDays, of(a)?.basic, of(a)?.tds, of(a)?.net]).toEqual(['31', '31000.00', '100.00', '30900.00']);
      expect([of(b)?.paidDays, of(b)?.basic, of(b)?.hra, of(b)?.adjustment, of(b)?.net]).toEqual(['30', '15000.00', '3000.00', '500.00', '18500.00']);
      // C: 15 days at 1,000, 14 at 2,000 and half a day at 2,000 (the unpaid 20th and half the 21st are docked): 44,000, less 400 recovered.
      expect([of(c)?.paidDays, of(c)?.basic, of(c)?.advanceRecovered, of(c)?.net]).toEqual(['29.5', '44000.00', '400.00', '43600.00']);
      // The maker can't approve their own run, and an approved month isn't prepared again until it's reopened.
      expect((await approve(call, id)).body['code']).toBe('own_request');
      return id;
    });
    await serve(owner.principal, async (call) => expect((await approve(call, month)).status).toBe(200));
    await serve(maker.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2025-08' })).body['code']).toBe('month_not_open'));
    // Dr Salaries 93,500; Cr Salaries Payable 93,000, TDS 100 and Staff Advances 400: both sides 93,500.
    expect(await linesOf(month)).toEqual([
      { key: 'salaries', debit: '93500.00', credit: '0.00' }, { key: 'salaries_payable', debit: '0.00', credit: '93000.00' },
      { key: 'staff_advances', debit: '0.00', credit: '400.00' }, { key: 'tds_payable', debit: '0.00', credit: '100.00' }]);
    // The month is closed: attendance and salary can't change in it.
    await serve((await person('hr')).principal, async (call) => {
      const fix = await call('POST', '/hr/attendance/corrections', { employeeId: a, day: '2025-08-12', status: 'absent', late: false, reason: 'Late fix' });
      expect([fix.status, fix.body['code']]).toEqual([422, 'month_closed']);
    });
    await serve(maker.principal, async (call) => {
      const s = await call('POST', '/payroll/salaries', { employeeId: a, fromDate: '2025-08-10', basic: '1.00', hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: false });
      expect([s.status, s.body['code']]).toEqual([422, 'month_closed']);
    });
    // Preparer, approver and payer are three people: the preparer is refused, and the approver holds no payment key.
    await serve(maker.principal, async (call) => expect((await payIt(call, month, { accountId: await cash() })).body['code']).toBe('same_person'));
    await serve(owner.principal, async (call) => expect((await payIt(call, month, { accountId: await cash() })).body['code']).toBe('forbidden'));
    // The payer (with pay:read) pays one by id; accounts pays the other two, all that's left, seeing no one's pay.
    await serve(payer.principal, async (call) => {
      const first = (await slipsOf(call, month))[0]?.id ?? '';
      const done = await payIt(call, month, { accountId: await cash(), payslipIds: [first] });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
    });
    // Two are left: a batch under the minimum of 3 needs pay:read even when it is all that's left, and the list shows no total for them.
    await serve(accounts.principal, async (call) => {
      const rest = await payIt(call, month, { accountId: await cash() });
      expect([rest.status, rest.body['code']]).toEqual([422, 'batch_too_small']);
      expect((await monthsList(call)).find((m) => m.month === '2025-08')).toMatchObject({ status: 'approved', count: 3, unpaidCount: 2, unpaidTotal: null });
      expect((await call('POST', `/payroll/months/${month}/reopen`, { id: month, reason: 'x' })).status).toBe(403);
    });
    await serve(owner.principal, async (call) => {
      const r = await call('POST', `/payroll/months/${month}/reopen`, { id: month, reason: 'Part paid' });
      expect([r.status, r.body['code']]).toEqual([422, 'month_part_paid']);
    });
    await serve(maker.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2025-08' })).body['code']).toBe('month_not_open'));
    await serve(payer.principal, async (call) => {
      const rest = await payIt(call, month, { accountId: await cash() });
      expect(rest.status, JSON.stringify(rest.body)).toBe(200);
      expect(rest.body['count']).toBe(2);
      expect((await monthsList(call)).find((m) => m.month === '2025-08')).toMatchObject({ status: 'paid', count: 3, unpaidCount: 0 });
    });
    // A paid month never reopens.
    await serve(owner.principal, async (call) => {
      const r = await call('POST', `/payroll/months/${month}/reopen`, { id: month, reason: 'Too late' });
      expect([r.status, r.body['code']]).toEqual([422, 'month_not_approved']);
    });
    // An advance posts Dr Staff Advances, Cr Cash, and nobody gives their own.
    await serve(accounts.principal, async (call) => {
      const given = await call('POST', '/payroll/advances', { employeeId: b, amount: '500.00', perMonth: '100.00', accountId: await cash() });
      expect(given.status, JSON.stringify(given.body)).toBe(200);
      expect(await lines('salary_advances', given.body['id'] as string)).toEqual([
        { key: 'cash', debit: '0.00', credit: '500.00' }, { key: 'staff_advances', debit: '500.00', credit: '0.00' }]);
      await asSystem('update radcore.employees set user_id = $1 from p where id = $2', [accounts.id, a]);
      const own = await call('POST', '/payroll/advances', { employeeId: a, amount: '500.00', perMonth: '100.00', accountId: await cash() });
      expect([own.status, own.body['code']]).toEqual([422, 'own_advance']);
    });
  });

  it('reopens with a reversal, redoes the month on its own copied rules, and shows nobody a person’s pay in a small batch without pay:read', async () => {
    await quiet();
    await books();
    const [maker, owner, owner2, payer, accounts] = [await person('admin'), await person('owner'), await person('owner'), await person('admin'), await person('accounts')];
    for (const n of ['A', 'B', 'C', 'D', 'E']) {
      const id = await employee(`Emp ${n}`, [['2025-04-01', '28000.00', '0.00', '0.00']]);
      await presentAll(id, '2025-09-01', '2025-09-30');
    }
    await setting('hr.rules_confirmed', 'false');
    await zeroRates(false);
    const month = await serve(maker.principal, async (call) => (await call('POST', '/payroll/months', { month: '2025-09' })).body['id'] as string);
    // Unconfirmed rules stop an approval; confirmed, it posts 5 × 28,000.
    await serve(owner.principal, async (call) => {
      const no = await approve(call, month);
      expect([no.status, no.body['code']]).toEqual([422, 'rules_unchecked']);
      await setting('hr.rules_confirmed', 'true');
      const open = await approve(call, month);
      expect([open.status, open.body['code']]).toEqual([422, 'statutory_unchecked']);
      await confirmRules();
      expect((await approve(call, month)).status).toBe(200);
      expect(await linesOf(month)).toEqual([{ key: 'salaries', debit: '140000.00', credit: '0.00' }, { key: 'salaries_payable', debit: '0.00', credit: '140000.00' }]);
      const re = await call('POST', `/payroll/months/${month}/reopen`, { id: month, reason: 'A figure was wrong' });
      expect(re.status, JSON.stringify(re.body)).toBe(200);
      expect((await call('POST', `/payroll/months/${month}/reopen`, { id: month, reason: 'Again' })).body['code']).toBe('month_not_approved');
    });
    // Reopened: the days are free again, and the month is prepared again on its own copy of the rules.
    {
      await serve(maker.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2025-09' })).status).toBe(200));
      // The owner who reopened it approves the re-run: reopening makes no figure, only the maker's run counts. Same 140,000 (28 days over 28).
      await serve(owner.principal, async (call) => {
      // D-20: a holder of payroll:approve without pay:read can't see or approve a month (a role can't be built that way, so the key is dropped here).
      const blind = { ...owner.principal, permissions: owner.principal.permissions.filter((k) => k !== 'pay:read') };
      await serve(blind, async (b) => {
        expect(((await b('GET', `/approvals/payroll-month${q({ filter: {}, limit: 200 })}`)).body['items'] as unknown[]).length).toBe(0);
        const pending = (await call('GET', `/approvals/payroll-month${q({ filter: {}, limit: 200 })}`)).body['items'] as { id: string; recordId: string }[];
        const aid = pending.find((p) => p.recordId === month)?.id ?? '';
        const no = await b('POST', `/approvals/payroll-month/${aid}/decision`, { id: aid, decision: 'reject', reason: 'x' });
        expect([no.status, no.body['code']]).toEqual([422, 'pay_read_needed']);
      });
        const again = await approve(call, month);
        expect(again.status, JSON.stringify(again.body)).toBe(200);
      });
      expect(await linesOf(month)).toEqual([{ key: 'salaries', debit: '140000.00', credit: '0.00' }, { key: 'salaries_payable', debit: '0.00', credit: '140000.00' }]);
    }
    const ids = await serve(payer.principal, async (call) => (await slipsOf(call, month)).map((r) => r.id));
    await serve(accounts.principal, async (call) => {
      const account = await cash();
      // 3 of 5 leaves 2 unpaid, and 2 of 5 is a batch of 2: both would show a person's pay (minimum 3).
      for (const n of [3, 2, 1]) {
        const small = await payIt(call, month, { accountId: account, payslipIds: ids.slice(0, n) });
        expect([small.status, small.body['code']]).toEqual([422, 'batch_too_small']);
      }
    });
    // With pay:read the payer may pay 2; accounts then pays the 3 left, which is all of what's left.
    await serve(payer.principal, async (call) => expect((await payIt(call, month, { accountId: await cash(), payslipIds: ids.slice(0, 2) })).status).toBe(200));
    await serve(owner2.principal, async (call) => expect((await call('POST', `/payroll/months/${month}/reopen`, { id: month, reason: 'Late' })).body['code']).toBe('month_part_paid'));
    await serve(accounts.principal, async (call) => {
      const rest = await payIt(call, month, { accountId: await cash() });
      expect(rest.status, JSON.stringify(rest.body)).toBe(200);
      expect(rest.body['count']).toBe(3);
      expect((await monthsList(call)).find((m) => m.month === '2025-09')?.status).toBe('paid');
    });
  });

  it('pays calendar days and half a day of leave, and refuses to approve a month that changed since it was prepared', async () => {
    await quiet();
    await books();
    const [maker, owner] = [await person('admin'), await person('owner')];
    await confirmRules();
    const x = await employee('Xena X', [['2025-04-01', '26000.00', '2600.00', '0.00']]);
    await presentAll(x, '2025-07-01', '2025-07-31');
    // Half a day of leave beside a worked half (ADR-014 §4): the 10th is leave + present (a whole day), the 11th leave + absent (half),
    // the 12th unpaid leave + present (half): 28 whole days and 2,000 of 31,000 over 31 days = 30,000.
    const y = await employee('Yara Y', [['2025-04-01', '31000.00', '0.00', '0.00']]);
    await presentAll(y, '2025-07-01', '2025-07-31', ['2025-07-10', '2025-07-11', '2025-07-12']);
    await asSystem(`insert into radcore.attendance_days (employee_id, day, status, source, leave_halves, unpaid_halves) select $1, d, s, 'hr', 1, u from p,
      (values ('2025-07-10'::date, 'present', 0), ('2025-07-11', 'absent', 0), ('2025-07-12', 'present', 1)) v(d, s, u)`, [y]);
    {
      const month = await serve(maker.principal, async (call) => {
        const id = (await call('POST', '/payroll/months', { month: '2025-07' })).body['id'] as string;
        // 31 paid days over the month's 31 calendar days is exactly the salary.
        const slip = (await slipsOf(call, id)).find((r) => r.employeeId === x);
        expect([slip?.basic, slip?.hra, slip?.net]).toEqual(['26000.00', '2600.00', '28600.00']);
        expect((await slipsOf(call, id)).find((r) => r.employeeId === y)?.basic).toBe('30000.00');
        return id;
      });
      // A day corrected after the month was prepared isn't in its payslip: approval refuses, and preparing again takes it in.
      await asSystem(`update radcore.attendance_days set status = 'absent' from p where employee_id = $1 and day = '2025-07-10'`, [x]);
      await serve(owner.principal, async (call) => {
        const stale = await approve(call, month);
        expect([stale.status, stale.body['code']]).toEqual([422, 'prepare_stale']);
      });
      await serve(maker.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2025-07' })).status).toBe(200));
      await serve(owner.principal, async (call) => expect((await approve(call, month)).status).toBe(200));
    }
  });
  // RAD-217 (ADR-014 §8): PF, ESIC and professional tax worked by hand for April 2025 (before the zero rows above), in Maharashtra.
  // A earns 20,000: PF on 15,000 (employee 1,800; EPS 8.33% = 1,249.50 → 1,250; EPF 12% = 1,800 less EPS = 550; EDLI and admin 75 each),
  // ESIC on 20,000 (150 and 650, rounded up), PT 200. B earns 25,000: the same PF, no ESIC (over 21,000), PT 200.
  it('works PF, ESIC and PT, posts each to its own payable, balances, and recovers an advance only once across open months', async () => {
    await books();
    await asSystem(`update radcore.pf_rates set confirmed = true from p where effective_from = '2014-09-01'`);
    await asSystem(`update radcore.esic_rates set confirmed = true from p where effective_from = '2019-07-01'`);
    // Every state's rows (the earlier tests' people, in Delhi, are in April's month too).
    await asSystem(`update radcore.pt_slabs set confirmed = true from p`);
    await asSystem(`update radcore.lwf_rates set confirmed = true from p`);
    await setting('hr.rules_confirmed', 'true');
    const [maker, maker2, owner] = [await person('admin'), await person('admin'), await person('owner')];
    const a = await employee('Statutory A', [['2025-04-01', '20000.00', '0.00', '0.00']]);
    const b = await employee('Statutory B', [['2025-04-01', '25000.00', '0.00', '0.00']]);
    await asSystem(`update radcore.employees set work_state = '27' from p where id = any($1::uuid[])`, [[a, b]]);
    for (const id of [a, b]) { await presentAll(id, '2025-04-01', '2025-04-30'); await presentAll(id, '2025-05-01', '2025-05-31'); }
    await asSystem(`insert into radcore.salary_advances (employee_id, given_on, amount, per_month, entry_id) select $1, '2025-03-15', '500.00', '400.00', $2 from p`, [a, randomUUID()]);
    const only = (rows: Slip[]) => rows.filter((r) => [a, b].includes(r.employeeId));
    const april = await serve(maker.principal, async (call) => {
      const id = (await call('POST', '/payroll/months', { month: '2025-04' })).body['id'] as string;
      const rows = only(await slipsOf(call, id));
      const sa = rows.find((r) => r.employeeId === a);
      expect([sa?.pfEmployee, sa?.pfEps, sa?.pfEpf, sa?.pfEdli, sa?.pfAdmin, sa?.esicEmployee, sa?.esicEmployer, sa?.pt, sa?.lwfEmployee, sa?.advanceRecovered, sa?.net])
        .toEqual(['1800.00', '1250.00', '550.00', '75.00', '75.00', '150.00', '650.00', '200.00', '0.00', '400.00', '17450.00']);
      const sb = rows.find((r) => r.employeeId === b);
      expect([sb?.pfEmployee, sb?.esicEmployee, sb?.esicEmployer, sb?.pt, sb?.net]).toEqual(['1800.00', '0.00', '0.00', '200.00', '23000.00']);
      return id;
    });
    // May is prepared while April is still open: A's advance has only 100 left after April's 400, so May recovers 100, not another 400.
    await serve(maker.principal, async (call) => {
      const id = (await call('POST', '/payroll/months', { month: '2025-05' })).body['id'] as string;
      expect(only(await slipsOf(call, id)).find((r) => r.employeeId === a)?.advanceRecovered).toBe('100.00');
    });
    // Someone else prepares April again; the first preparer is still refused as approver.
    await serve(maker2.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2025-04' })).status).toBe(200));
    await serve(maker.principal, async (call) => expect((await approve(call, april)).body['code']).toBe('own_request'));
    await serve(owner.principal, async (call) => expect((await approve(call, april)).status).toBe(200));
    const got = Object.fromEntries((await linesOf(april)).map((l) => [l.key, l]));
    const dc = (k: string) => [got[k]?.debit, got[k]?.credit];
    expect([dc('employer_pf'), dc('employer_esic'), dc('salaries_payable'), dc('pf_payable'), dc('esic_payable'), dc('pt_payable'), dc('staff_advances')]).toEqual([
      ['3900.00', '0.00'], ['650.00', '0.00'], ['0.00', '40450.00'], ['0.00', '7500.00'], ['0.00', '800.00'], ['0.00', '400.00'], ['0.00', '400.00']]);
    expect(got['salaries']?.debit).toBe('45000.00');
  });
});
