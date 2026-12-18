// RAD-219 (ADR-014 §10, D-12) on a real PostgreSQL over real HTTP: an exit is recorded by HR; the sign-in goes off after the last
// day (at once for a past one, else by the nightly job); open tasks and jobs are freed; the final settlement (salary to the last
// day, leave paid out, the advance taken in full) is prepared by one person and approved by another; and the history stays. Dates are fixed and past.
import { applyDueExits } from '@radcore/lib-hr';
import { releaseLeaverTasks } from '@radcore/lib-ops';
import { releaseLeaverJobs } from '@radcore/lib-service';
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

describe.skipIf(!url || !superUrl)('leaving the company', () => {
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
  // The lines of the month's entry now in force (a reopen reverses one and approving posts another).
  const linesOf = async (month: string) => (await su.query<{ key: string; debit: string; credit: string }>(
    `select a.system_key as key, l.debit, l.credit from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id
     join radcore.payroll_months m on m.entry_id = l.entry_id where m.id = $1 order by a.system_key`, [month])).rows;
  const slipsOf = async (call: Call, id: string) => (await call('GET', `/payroll/months/${id}${q({ id })}`)).body['payslips'] as Slip[];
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

  it('records an exit, switches the sign-in off, frees the work, settles the final month with a second person, and keeps the history', async () => {
    await quiet();
    await books();
    const [maker, owner] = [await person('admin'), await person('owner')];
    const leaver = await person('accounts');
    const e = await employee('Leaving L', [['2025-04-01', '30000.00', '0.00', '0.00']]);
    await asSystem(`update radcore.employees set user_id = $1, joined_on = '2025-04-01' from p where id = $2`, [leaver.id, e]);
    await presentAll(e, '2025-11-01', '2025-11-10');
    await asSystem(`insert into radcore.salary_advances (employee_id, given_on, amount, per_month, entry_id) select $1, '2025-07-15', '1000.00', '400.00', $2 from p`, [e, randomUUID()]);
    const type = (await asSystem(`insert into radcore.leave_types (name, paid, days_a_year, encashed) select $1, true, 12, true from p returning id`, [`EL ${tag()}`])).rows[0] as { id: string };
    await asSystem(`insert into radcore.leave_ledger (employee_id, type_id, day, halves, why, period) select $1, $2, '2025-10-31', 4, 'accrual', '2025-10' from p`, [e, type.id]);
    const task = (await asSystem(`insert into radcore.tasks (title, owner) select 'Count stock', $1 from p returning id`, [`user:${leaver.id}`])).rows[0] as { id: string };
    const job = (await asSystem(`, party as (insert into radcore.parties (name, state_code, customer) select 'Leaver Co', '07', true from p returning id),
      pt as (insert into radcore.product_types (name) select $2 from p returning id)
      insert into radcore.jobs (status, issue, warranty, technician_id, party_id, product_type_id, model_text)
      select 'repair', 'No power', 'out_of_warranty', $1, party.id, pt.id, 'M1' from party, pt returning id`, [`user:${leaver.id}`, `PT ${tag()}`])).rows[0] as { id: string };
    await confirmRules();
    const status = async () => ({
      user: ((await su.query(`select status from radcore.users where id = $1`, [leaver.id])).rows[0] as { status: string }).status,
      active: ((await su.query(`select active from radcore.employees where id = $1`, [e])).rows[0] as { active: boolean }).active,
    });

    // A future last day records the exit but leaves the person on until the day has passed.
    await serve(HR, async (call) => {
      expect((await call('POST', `/hr/employees/${e}/exit`, { id: e, kind: 'resignation', lastDay: '2025-03-01' })).body['code']).toBe('exit_before_joined');
      const far = await call('POST', `/hr/employees/${e}/exit`, { id: e, kind: 'resignation', lastDay: '2099-01-01', reason: 'Moving away' });
      expect([far.status, far.body['applied']]).toEqual([200, false]);
      expect((await call('POST', `/hr/employees/${e}/exit`, { id: e, kind: 'termination', lastDay: '2025-11-10' })).body['code']).toBe('exit_recorded');
    });
    expect(await status()).toEqual({ user: 'active', active: true });
    // The date comes round: the nightly job switches them and their sign-in off, and does it once.
    await asSystem(`update radcore.employees set exit_on = '2025-11-10' from p where id = $1`, [e]);
    const night: Principal = { kind: 'system', name: 'night', permissions: ['tasks:write', 'jobs:assign'] };
    await runInTransaction(db, WRITE, night, randomUUID(), (ctx) => applyDueExits(ctx));
    await runInTransaction(db, WRITE, night, randomUUID(), (ctx) => applyDueExits(ctx));
    expect(await status()).toEqual({ user: 'disabled', active: false });
    // Their open task and job are freed for someone to take, and the history is kept.
    await runInTransaction(db, WRITE, night, randomUUID(), (ctx) => releaseLeaverTasks(ctx));
    await runInTransaction(db, WRITE, night, randomUUID(), (ctx) => releaseLeaverJobs(ctx));
    expect((await su.query(`select owner from radcore.tasks where title = 'Count stock' and id = $1`, [task.id])).rows).toEqual([{ owner: null }]);
    expect((await su.query(`select technician_id from radcore.jobs where id = $1`, [job.id])).rows).toEqual([{ technician_id: null }]);

    // The final settlement: only once the exit is recorded; one person prepares it and another approves it.
    const final = await serve(maker.principal, async (call) => {
      const none = await call('POST', '/payroll/finals', { employeeId: (await employee('No Exit', [['2025-04-01', '1000.00', '0.00', '0.00']])) });
      expect([none.status, none.body['code']]).toEqual([422, 'no_exit']);
      const made = await call('POST', '/payroll/finals', { employeeId: e });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const id = made.body['id'] as string;
      // 10 of November's 30 days at 30,000 = 10,000; 4 halves of encashed leave = 2 days at 1,000 = 2,000; the 1,000 advance taken in full.
      const s = (await slipsOf(call, id))[0] as Slip & { encashment: string };
      expect([s.paidDays, s.basic, s.encashment, s.advanceRecovered, s.net]).toEqual(['10', '10000.00', '2000.00', '1000.00', '11000.00']);
      expect((await approve(call, id)).body['code']).toBe('own_request');
      return id;
    });
    await serve(owner.principal, async (call) => expect((await approve(call, final)).status).toBe(200));
    expect(await linesOf(final)).toEqual([{ key: 'salaries', debit: '12000.00', credit: '0.00' }, { key: 'salaries_payable', debit: '0.00', credit: '11000.00' },
      { key: 'staff_advances', debit: '0.00', credit: '1000.00' }]);
    // The leaver's attendance, pay and exit all stay readable by HR and pay: nothing is deleted.
    await serve((await person('hr')).principal, async (call) => {
      const days = await call('GET', `/hr/attendance/days${q({ employeeId: e, month: '2025-11' })}`);
      expect([days.status, (days.body['days'] as unknown[]).length]).toEqual([200, 10]);
      const profile = await call('GET', `/hr/employees/${e}${q({ id: e })}`);
      expect(profile.body['exit']).toEqual({ kind: 'resignation', lastDay: '2025-11-10', reason: 'Moving away' });
    });
    expect(Number(((await su.query(`select count(*) from radcore.payslips p join radcore.payroll_months m on m.id = p.month_id where m.employee_id = $1`, [e])).rows[0] as { count: string }).count)).toBe(1);
  });
});
