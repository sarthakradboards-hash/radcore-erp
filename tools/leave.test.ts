// RAD-215 (ADR-014 §5) on a real PostgreSQL over real HTTP: leave types come with the D-14 defaults; a person asks for
// leave and their manager approves it (never themself), the balance drops and the register shows it; leave over the balance
// is refused, or goes unpaid by setting; the nightly accrual is exact and once only; and a stranger decides nothing.
import { randomBytes, randomUUID } from 'node:crypto';
import { accrueLeave, accrueMonth } from '../packages/lib-hr/src/index.ts';
import { loadConfig, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import hr from '../apps/api/src/routes/hr.ts';
import { principalFor } from '../packages/lib-platform/src/auth/principal.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ DATABASE_URL: `postgres://radcore:${testPassword()}@127.0.0.1:1/radcore` }), 'api');
const ORIGIN = config().publicOrigin;
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SYSTEM: Principal = { kind: 'system', name: 'test', permissions: [] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (input: object) => `?input=${encodeURIComponent(JSON.stringify(input))}`;
type Call = (method: string, path: string, body?: object) => Promise<{ status: number; body: Record<string, unknown> }>;

describe.skipIf(!url || !superUrl)('attendance', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  async function serve<T>(principal: Principal, fn: (call: Call) => Promise<T>): Promise<T> {
    const app = createApp(config(), { info: () => undefined, error: () => undefined }, { db, authenticate: async () => principal,
      routes: hr });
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

  const HALVES = 30; // 15 days, as a granted balance
  async function grant(employee: string) {
    const earned = (await su.query<{ id: string }>(`select id from radcore.leave_types where name = 'Earned'`)).rows[0]?.id ?? '';
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.leave_ledger (employee_id, type_id, day, halves, why, period) select $1, $2, '2026-01-01', $3, 'accrual', $4 from p`,
    [employee, earned, HALVES, `T-${tag()}`]);
    return earned;
  }

  it('asks, is approved by the manager, drops the balance and shows on the register; own, short and stranger are refused', async () => {
    const hrPerson = await staff('hr');
    const boss = await staff('stores', hrPerson.employee);
    const worker = await staff('stores', boss.employee);
    const stranger = await staff('stores');
    const earned = await grant(worker.employee);
    const range = { typeId: earned, fromDay: '2026-01-05', toDay: '2026-01-06', half: false };
    const onHand = async (who: Principal) => serve(who, async (call) =>
      ((await call('GET', `/me/leave${q({})}`)).body['onHand'] as { typeId: string; halves: number }[]).find((b) => b.typeId === earned)?.halves);

    const asked = await serve(worker.principal, async (call) => {
      const types = (await call('GET', `/hr/leave-types${q({})}`)).body['items'] as { name: string }[];
      expect(['Earned', 'Casual', 'Sick'].every((n) => types.some((t) => t.name === n))).toBe(true);
      const id = (await call('POST', '/me/leave', range)).body['id'] as string;
      expect((await call('POST', '/me/leave', { ...range, toDay: '2026-01-05' })).body['code']).toBe('leave_overlaps');
      expect((await call('POST', '/me/leave', { ...range, fromDay: '2026-02-02', toDay: '2026-03-31' })).body['code']).toBe('leave_short');
      expect((await call('POST', '/me/leave', { ...range, fromDay: '2026-01-04', toDay: '2026-01-04' })).body['code']).toBe('no_working_days');
      expect((await call('POST', `/hr/leave/${id}/decision`, { decision: 'approve' })).body['code']).toBe('not_your_team');
      return id;
    });
    await serve(stranger.principal, async (call) => {
      expect((await call('POST', `/hr/leave/${asked}/decision`, { decision: 'approve' })).body['code']).toBe('not_your_team');
      expect((await call('GET', `/hr/leave${q({})}`)).body['items']).toEqual([]);
    });
    await serve(boss.principal, async (call) => {
      expect(((await call('GET', `/hr/leave${q({})}`)).body['items'] as { id: string }[]).map((r) => r.id)).toEqual([asked]);
      expect((await call('POST', `/hr/leave/${asked}/decision`, { decision: 'reject' })).status).toBe(400);
      expect((await call('POST', `/hr/leave/${asked}/decision`, { decision: 'approve' })).status).toBe(200);
      expect((await call('POST', `/hr/leave/${asked}/decision`, { decision: 'approve' })).body['code']).toBe('not_pending');
      const shown = (await call('GET', `/hr/attendance/days${q({ employeeId: worker.employee, month: '2026-01' })}`)).body as { days: { day: string; status: string; source: string }[] };
      expect(shown.days.filter((d) => ['2026-01-05', '2026-01-06'].includes(d.day)).map((d) => [d.status, d.source])).toEqual([['leave', 'hr'], ['leave', 'hr']]);
    });
    expect(await onHand(worker.principal)).toBe(HALVES - 4);

    // HR's own ask can't be decided by themself (own_request), though they hold leave:approve; their manager-less peer can.
    await serve(hrPerson.principal, async (call) => {
      const own = (await call('POST', '/me/leave', { ...range, typeId: await grant(hrPerson.employee) })).body['id'] as string;
      expect((await call('POST', `/hr/leave/${own}/decision`, { decision: 'approve' })).body['code']).toBe('own_request');
      expect(((await call('GET', `/hr/leave${q({})}`)).body['items'] as { id: string }[]).some((r) => r.id === own)).toBe(false);
    });
  });

  it('rejects with a reason, leaves the balance, and approves over the balance as unpaid when the setting says', async () => {
    const hrPerson = await staff('hr');
    const worker = await staff('stores', hrPerson.employee);
    const earned = await grant(worker.employee);
    const ask = (call: Call, fromDay: string, toDay: string) => call('POST', '/me/leave', { typeId: earned, fromDay, toDay, half: false });
    const one = await serve(worker.principal, async (call) => (await ask(call, '2026-04-06', '2026-04-07')).body['id'] as string);
    await serve(hrPerson.principal, async (call) => {
      expect((await call('POST', `/hr/leave/${one}/decision`, { decision: 'reject', reason: 'Busy week' })).status).toBe(200);
    });
    const mine = await serve(worker.principal, async (call) => (await call('GET', `/me/leave${q({})}`)).body);
    expect(mine['requests']).toEqual([expect.objectContaining({ id: one, status: 'rejected', reason: 'Busy week' })]);
    expect((mine['onHand'] as { typeId: string; halves: number }[]).find((b) => b.typeId === earned)?.halves).toBe(HALVES);

    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.settings (key, value) select 'hr.leave_over_balance', '"unpaid"'::json from p on conflict (key) do update set value = excluded.value`);
    try {
      // Twenty-four working days (Mon-Sat) is 48 halves against 30: 18 unpaid.
      const big = await serve(worker.principal, async (call) => (await ask(call, '2026-05-04', '2026-05-30')).body['id'] as string);
      await serve(hrPerson.principal, async (call) => {
        expect((await call('POST', `/hr/leave/${big}/decision`, { decision: 'approve' })).status).toBe(200);
      });
      const { rows } = await su.query<{ halves: number; unpaid_halves: number }>('select halves, unpaid_halves from radcore.leave_requests where id = $1', [big]);
      expect(rows[0]).toEqual({ halves: 48, unpaid_halves: 18 });
      // Only the 30 paid halves are debited: the balance is zero, not -18 (payroll docks the unpaid days, once).
      expect(await serve(worker.principal, async (call) =>
        ((await call('GET', `/me/leave${q({})}`)).body['onHand'] as { typeId: string; halves: number }[]).find((b) => b.typeId === earned)?.halves)).toBe(0);
    } finally {
      await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.settings set value = '"refuse"'::json from p where key = 'hr.leave_over_balance'`);
    }
  });

  it('freezes the unpaid halves on the register, refuses a day already marked, and refuses a closed month (RAD-216)', async () => {
    const hrPerson = await staff('hr');
    const worker = await staff('stores', hrPerson.employee);
    const earned = await grant(worker.employee);
    const ask = (call: Call, fromDay: string, toDay: string) => call('POST', '/me/leave', { typeId: earned, fromDay, toDay, half: false });
    const mark = (day: string) => su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.attendance_days (employee_id, day, status, source) select $1, $2, 'present', 'hr' from p`, [worker.employee, day]);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.settings (key, value) select 'hr.leave_over_balance', '"unpaid"'::json from p on conflict (key) do update set value = excluded.value`);
    try {
      // 2026-06-01 (Mon) is already marked present: approving leave over it is refused, not silently overwritten.
      await mark('2026-06-01');
      const clash = await serve(worker.principal, async (call) => (await ask(call, '2026-06-01', '2026-06-01')).body['id'] as string);
      await serve(hrPerson.principal, async (call) => {
        const res = await call('POST', `/hr/leave/${clash}/decision`, { decision: 'approve' });
        expect([res.status, res.body['code']]).toEqual([422, 'day_marked']);
      });
      // Twenty-six working days against 30 halves: the 22 unpaid halves are stored per day, so a holiday added later changes nothing.
      const big = await serve(worker.principal, async (call) => (await ask(call, '2026-07-01', '2026-07-31')).body['id'] as string);
      await serve(hrPerson.principal, async (call) => expect((await call('POST', `/hr/leave/${big}/decision`, { decision: 'approve' })).status).toBe(200));
      const days = await su.query<{ halves: number; unpaid: number }>(`select count(*)::int as halves, coalesce(sum(unpaid_halves), 0)::int as unpaid
        from radcore.attendance_days where employee_id = $1 and day between '2026-07-01' and '2026-07-31' and status = 'leave'`, [worker.employee]);
      const { rows } = await su.query<{ unpaid_halves: number }>('select unpaid_halves from radcore.leave_requests where id = $1', [big]);
      expect(days.rows[0]?.unpaid).toBe(rows[0]?.unpaid_halves);
      // Half a day of leave sits beside a worked half: the present day stays present with its leave half, and a day with no row is absent + ½ leave.
      await mark('2026-08-03');
      const halfOf = (day: string) => serve(worker.principal, async (call) => (await call('POST', '/me/leave', { typeId: earned, fromDay: day, toDay: day, half: true })).body['id'] as string);
      for (const day of ['2026-08-03', '2026-08-04']) {
        const id = await halfOf(day);
        await serve(hrPerson.principal, async (call) => expect((await call('POST', `/hr/leave/${id}/decision`, { decision: 'approve' })).status).toBe(200));
      }
      expect((await su.query(`select day::text, status, leave_halves from radcore.attendance_days where employee_id = $1 and day in ('2026-08-03', '2026-08-04') order by day`, [worker.employee])).rows)
        .toEqual([{ day: '2026-08-03', status: 'present', leave_halves: 1 }, { day: '2026-08-04', status: 'absent', leave_halves: 1 }]);
      // A closed month takes no leave decision (payroll closed it).
      await su.query(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.month_locks (month, closed) select '2026-09', true from p`);
      const late = await serve(worker.principal, async (call) => (await ask(call, '2026-09-07', '2026-09-07')).body['id'] as string);
      await serve(hrPerson.principal, async (call) => {
        const res = await call('POST', `/hr/leave/${late}/decision`, { decision: 'approve' });
        expect([res.status, res.body['code']]).toEqual([422, 'month_closed']);
      });
    } finally {
      await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.settings set value = '"refuse"'::json from p where key = 'hr.leave_over_balance'`);
    }
  });

  it('accrues the month just ended once, in exact halves, for every active employee', async () => {
    const worker = await staff('stores');
    const run = () => runInTransaction(db, WRITE, { kind: 'system', name: 'leave-accrual', permissions: ['leave:approve'] }, randomUUID(), (ctx) => accrueLeave(ctx));
    await run();
    const sum = async () => Number((await su.query<{ n: string | null }>(`select sum(halves) n from radcore.leave_ledger where employee_id = $1 and why = 'accrual'`, [worker.employee])).rows[0]?.n ?? 0);
    const once = await sum();
    // Earned 15 days, Casual 7 and Sick 7: a month's accrual is a few halves each, and never zero in total.
    expect(once).toBeGreaterThan(0);
    await run();
    expect(await sum()).toBe(once);
  });

  it('lapses only what is over the carry cap at the closing year\'s end, not counting the next year\'s leave', async () => {
    const worker = await staff('stores');
    const earned = await grant(worker.employee);
    const put = (day: string, halves: number, why: string, period: string | null) => su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.leave_ledger (employee_id, type_id, day, halves, why, period) select $1, $2, $3, $4, $5, $6 from p`, [worker.employee, earned, day, halves, why, period]);
    await put('2030-06-01', 70, 'accrual', 'T-2030');
    await put('2031-01-05', -10, 'taken', null);
    await runInTransaction(db, WRITE, { kind: 'system', name: 'leave-accrual', permissions: ['leave:approve'] }, randomUUID(), (ctx) => accrueMonth(ctx, '2030-12-31'));
    const rows = (await su.query<{ why: string; halves: number }>(`select why, halves from radcore.leave_ledger where employee_id = $1 and type_id = $2 and day <= '2030-12-31' order by why`, [worker.employee, earned])).rows;
    const through = rows.reduce((n, r) => n + r.halves, 0);
    // Earned carries 45 days (90 halves): 30 granted + 70 + December's accrual, less 90, lapses; January's -10 doesn't count.
    const lapse = rows.find((r) => r.why === 'lapse')?.halves ?? 0;
    expect(lapse).toBeLessThan(0);
    expect(through).toBe(90);
  });
});
