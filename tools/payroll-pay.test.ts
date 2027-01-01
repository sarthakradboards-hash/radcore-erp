// RAD-213 (ADR-014 §3, D-20) on a real PostgreSQL over real HTTP: a salary or bank change is a new row from a date,
// proposed by one admin and approved by another (maker-checker); an earlier salary stays as it was; a date already used
// is refused; and without pay:read (HR) every figure and account is masked, while the list shows only an account's
// last 4 digits even with it.
import { randomBytes, randomUUID } from 'node:crypto';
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
const HR: Principal = { kind: 'user', userId: '00000000-0000-4000-8000-000000000093', permissions: ['employees:read', 'employees:write', 'pii:read'] };
const q = (input: object) => `?input=${encodeURIComponent(JSON.stringify(input))}`;
type Call = (method: string, path: string, body?: object) => Promise<{ status: number; body: Record<string, unknown> }>;

describe.skipIf(!url || !superUrl)('salary history and bank details', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  async function serve<T>(principal: Principal, fn: (call: Call) => Promise<T>): Promise<T> {
    const app = createApp(config(), { info: () => undefined, error: () => undefined }, { db, authenticate: async () => principal,
      routes: [...hr, ...payroll] });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      return await fn(async (method, path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin',
            ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      });
    } finally {
      await server.stop();
    }
  }
  // A real person in a role that holds pay:write; an approver's account must predate the request.
  async function person(role: 'admin' | 'owner' | 'hr'): Promise<Principal> {
    const { rows } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, $2, 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), $3 from p returning id`,
    [`${role}.${tag().toLowerCase()}@example.in`, `Pay ${role}`, role]);
    return (await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, rows[0]?.id ?? ''))) ?? SYSTEM;
  }
  // The checker approves the one pending request of `kind` for `recordId`, exactly as shown.
  async function approve(call: Call, kind: string, recordId: string) {
    const pending = (await call('GET', `/approvals/${kind}${q({ filter: {}, limit: 200 })}`)).body['items'] as { id: string; recordId: string }[];
    const id = pending.find((p) => p.recordId === recordId)?.id ?? '';
    const shown = (await call('GET', `/approvals/${kind}/${id}${q({ id })}`)).body;
    return call('POST', `/approvals/${kind}/${id}/decision`, { id, decision: 'approve', versionHash: shown['versionHash'] });
  }

  it('changes salary and bank only by a second person, keeps the earlier salary, and masks it all without pay:read', async () => {
    const maker = await person('admin');
    const checker = await person('owner');
    const employee = (await serve(HR, (call) => call('POST', '/hr/employees', { code: `PAY-${tag()}`, name: 'Asha Rao' }))).body['id'] as string;
    const pay = (call: Call) => call('GET', `/payroll/employees/${employee}/pay${q({ id: employee })}`);
    const salary = (fromDate: string, basic: string) => ({ employeeId: employee, fromDate, basic, hra: '8000.00', otherAllowances: '2000.00', pfOnFullBasic: false });

    const [april, october, bank] = await serve(maker, async (call) => {
      const a = (await call('POST', '/payroll/salaries', salary('2026-04-01', '20000.00'))).body['id'] as string;
      // The maker can't approve their own.
      const own = await approve(call, 'salary-change', a);
      expect([own.status, own.body['code']]).toEqual([422, 'own_request']);
      const o = (await call('POST', '/payroll/salaries', salary('2026-10-01', '25000.00'))).body['id'] as string;
      const again = await call('POST', '/payroll/salaries', salary('2026-10-01', '26000.00'));
      expect([again.status, again.body['code']]).toEqual([422, 'date_taken']);
      const b = (await call('POST', '/payroll/bank-accounts', { employeeId: employee, fromDate: '2026-04-01', holder: 'Asha Rao',
        accountNumber: '123456789012', ifsc: 'sbin0001234' })).body['id'] as string;
      return [a, o, b];
    });
    // D-20: payroll:approve without pay:read neither opens nor decides a pay change.
    const blind = { ...checker, permissions: 'permissions' in checker ? checker.permissions.filter((k) => k !== 'pay:read') : [] } as Principal;
    const seen = await serve(checker, async (call) => {
      const pending = (await call('GET', `/approvals/salary-change${q({ filter: {}, limit: 200 })}`)).body['items'] as { id: string; recordId: string }[];
      const id = pending.find((p) => p.recordId === april)?.id ?? '';
      return { id, versionHash: (await call('GET', `/approvals/salary-change/${id}${q({ id })}`)).body['versionHash'] };
    });
    await serve(blind, async (call) => {
      expect((await call('GET', `/approvals/salary-change/${seen.id}${q({ id: seen.id })}`)).status).toBe(404);
      expect((await call('POST', `/approvals/salary-change/${seen.id}/decision`, { id: seen.id, decision: 'approve', versionHash: seen.versionHash })).body['code']).toBe('pay_read_needed');
    });
    await serve(checker, async (call) => {
      expect((await approve(call, 'salary-change', april)).body).toEqual({ status: 'approved' });
      // The bank change waits: still pending until approved.
      expect(((await pay(call)).body['banks'] as { status: string }[])[0]?.status).toBe('pending');
      expect((await approve(call, 'bank-change', bank)).body).toEqual({ status: 'approved' });
      expect((await approve(call, 'salary-change', october)).body).toEqual({ status: 'approved' });
      const seen = (await pay(call)).body;
      // Newest first; April's figures are as they were.
      expect(seen['salaries']).toEqual([
        expect.objectContaining({ id: october, fromDate: '2026-10-01', basic: '25000.00', status: 'approved' }),
        expect.objectContaining({ id: april, fromDate: '2026-04-01', basic: '20000.00', hra: '8000.00', status: 'approved' })]);
      expect(seen['banks']).toEqual([expect.objectContaining({ holder: 'Asha Rao', accountEnds: '9012', ifsc: 'SBIN0001234', status: 'approved' })]);
      expect((await call('GET', `/payroll/bank-accounts/${bank}${q({ id: bank })}`)).body).toEqual({ id: bank, accountNumber: '123456789012' });
    });
    // Without pay:read, even with pii:read, every pay figure is masked and no account can be seen.
    await serve(HR, async (call) => {
      const seen = (await pay(call)).body;
      expect((seen['salaries'] as Record<string, unknown>[])[0]).toMatchObject({ basic: { masked: '••••••' }, hra: { masked: '••••••' } });
      expect((seen['banks'] as Record<string, unknown>[])[0]).toMatchObject({ holder: { masked: '••••••' }, accountEnds: { masked: '••••••' } });
      expect((await call('GET', `/payroll/bank-accounts/${bank}${q({ id: bank })}`)).status).toBe(403);
      expect((await call('POST', '/payroll/salaries', salary('2027-01-01', '1.00'))).status).toBe(403);
    });
    // D-109: a real HR sees the figures and proposes, and can't open or decide what is waiting.
    await serve(await person('hr'), async (call) => {
      expect(((await pay(call)).body['salaries'] as { basic: string }[])[0]?.basic).toBe('25000.00');
      expect((await call('POST', '/payroll/salaries', salary('2027-01-01', '26000.00'))).status).toBe(200);
      expect((await call('GET', `/approvals/salary-change${q({ filter: {}, limit: 200 })}`)).status).toBe(403);
      expect((await call('GET', `/approvals/bank-change${q({ filter: {}, limit: 200 })}`)).status).toBe(403);
    });
    // The audit keeps who and when, never a figure, holder, account or IFSC (RC-036).
    const { rows } = await su.query<{ changed: string }>(`select changed::text from radcore.audit_log
      where table_name in ('salary_history', 'bank_accounts') and record_id = any($1)`, [[april, october, bank]]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.changed).join(' ')).not.toMatch(/20000|25000|8000|Asha Rao|123456789012|9012|SBIN/);
  });

  it('refuses to propose or approve a change to your own pay (own_pay), and lets you reject one', async () => {
    const me = await person('admin');
    const other = await person('owner');
    const mine = (await serve(HR, (call) => call('POST', '/hr/employees', { code: `OWN-${tag()}`, name: 'Me' }))).body['id'] as string;
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.employees set user_id = $1
      from p where id = $2`, [me.kind === 'user' ? me.userId : null, mine]);
    const salary = { employeeId: mine, fromDate: '2026-04-01', basic: '50000.00', hra: '0.00', otherAllowances: '0.00', pfOnFullBasic: true };
    await serve(me, async (call) => {
      const own = await call('POST', '/payroll/salaries', salary);
      expect([own.status, own.body['code']]).toEqual([422, 'own_pay']);
      const bank = await call('POST', '/payroll/bank-accounts', { employeeId: mine, fromDate: '2026-04-01', holder: 'Me', accountNumber: '111122223333', ifsc: 'SBIN0001234' });
      expect(bank.body['code']).toBe('own_pay');
    });
    const proposed = (await serve(other, (call) => call('POST', '/payroll/salaries', salary))).body['id'] as string;
    await serve(me, async (call) => {
      expect((await approve(call, 'salary-change', proposed)).body['code']).toBe('own_pay');
      const pending = (await call('GET', `/approvals/salary-change${q({ filter: {}, limit: 200 })}`)).body['items'] as { id: string; recordId: string }[];
      const id = pending.find((p) => p.recordId === proposed)?.id ?? '';
      const shown = (await call('GET', `/approvals/salary-change/${id}${q({ id })}`)).body;
      expect((await call('POST', `/approvals/salary-change/${id}/decision`, { id, decision: 'reject', reason: 'Not this one', versionHash: shown['versionHash'] })).body).toEqual({ status: 'rejected' });
    });
  });
});
