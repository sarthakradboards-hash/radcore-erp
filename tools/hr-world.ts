// What the HR and payroll tests (RAD-214 to RAD-219) share: the API over real HTTP as a chosen person, signed-in people,
// and a payroll's employees, rules and approval.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { loadConfig, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import hr from '../apps/api/src/routes/hr.ts';
import payroll from '../apps/api/src/routes/payroll.ts';
import { principalFor } from '../packages/lib-platform/src/auth/principal.ts';

export const url = process.env['TEST_DATABASE_URL'];
export const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
export const config = () => loadConfig(testSettings({ DATABASE_URL: `postgres://radcore:${testPassword()}@127.0.0.1:1/radcore` }), 'api');
export const ORIGIN = config().publicOrigin;
export const WRITE = { readOnly: false, isolation: 'read committed' } as const;
export const SYSTEM: Principal = { kind: 'system', name: 'test', permissions: [] };
export const tag = () => randomBytes(6).toString('hex').toUpperCase();
export const HR: Principal = { kind: 'user', userId: '00000000-0000-4000-8000-000000000093', permissions: ['employees:read', 'employees:write', 'attendance:write'] };
export const q = (input: object) => `?input=${encodeURIComponent(JSON.stringify(input))}`;
export type Call = (method: string, path: string, body?: object) => Promise<{ status: number; body: Record<string, unknown> }>;
export type Slip = { id: string; employeeId: string; paidDays: string; basic: string; hra: string; adjustment: string; tds: string; advanceRecovered: string; net: string } & Record<'pfEmployee' | 'pfEps' | 'pfEpf' | 'pfEdli' | 'pfAdmin' | 'esicEmployee' | 'esicEmployer' | 'pt' | 'lwfEmployee', string>;

type Database = ReturnType<typeof createDatabase>;
type Routes = NonNullable<Parameters<typeof createApp>[2]>['routes'];

function server(db: () => Database, routes: Routes) {
  return async function serve<T>(principal: Principal, fn: (call: Call) => Promise<T>): Promise<T> {
    const app = createApp(config(), { info: () => undefined, error: () => undefined }, { db: db(), authenticate: async () => principal, routes });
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
}

/** Called inside a describe, which it closes the pools of. */
export function hrWorld() {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const serve = server(() => db, hr);
  // A real signed-in person with a role, and the employee record linked to them (under `manager`, if any).
  async function staff(role: string, manager: string | null = null): Promise<{ principal: Principal; employee: string }> {
    const { rows } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, $2, 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), $3 from p returning id`,
    [`${role}.${tag().toLowerCase()}@example.in`, `Staff ${role}`, role]);
    const userId = rows[0]?.id ?? '';
    const emp = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.employees (code, name, user_id, manager_id) select $1, 'Staff', $2, $3 from p returning id`, [`AT-${tag()}`, userId, manager]);
    return { principal: (await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, userId))) ?? SYSTEM, employee: emp.rows[0]?.id ?? '' };
  }
  return { su, db, serve, staff };
}

/** The payroll tests' own database is made in their beforeAll, so both are asked for when used. */
export function payrollWorld(db: () => Database, su: { query: <R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, args?: unknown[]) => Promise<pg.QueryResult<R>> }) {
  const serve = server(db, [...hr, ...payroll]);
  const asSystem = (sql: string, args: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${sql}`, args);
  // Earlier payroll people leave the months; other test files' employees stay untouched (they run beside this one).
  const quiet = () => asSystem(`update radcore.employees set active = false from p where id in (select employee_id from radcore.salary_history where from_date < '2026-01-01')`);
  async function person(role: 'admin' | 'owner' | 'accounts' | 'hr'): Promise<{ principal: Principal; id: string }> {
    const { rows } = await asSystem(`insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, $2, 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), $3 from p returning id`, [`${role}.${tag().toLowerCase()}@example.in`, `Pay ${role}`, role]);
    const id = (rows[0] as { id: string }).id;
    return { principal: (await runInTransaction(db(), WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, id))) ?? SYSTEM, id };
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
  const cash = async () => ((await su.query(`select id from radcore.accounts where system_key = 'cash'`)).rows[0] as { id: string }).id;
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
    await runInTransaction(db(), WRITE, SYSTEM, randomUUID(), (ctx) => openFinancialYear(ctx, '2025-08-31'));
    const today = ((await su.query<{ d: string }>('select current_date::text as d')).rows[0] as { d: string }).d;
    await runInTransaction(db(), WRITE, SYSTEM, randomUUID(), (ctx) => openFinancialYear(ctx, today));
  };
  return { serve, asSystem, quiet, person, employee, presentAll, setting, zeroRates, confirmRules, cash, linesOf, slipsOf, approve, books };
}
