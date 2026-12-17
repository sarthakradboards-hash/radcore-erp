// RAD-214 (ADR-014 §4) on a real PostgreSQL over real HTTP: an employee clocks in and out on the server's time and a
// late mark follows the shift setting; their manager (or HR) corrects a day with a reason that keeps before and after;
// a stranger sees nothing of them; a clock never overwrites HR's mark; and holidays show in the month.
import { randomBytes, randomUUID } from 'node:crypto';
import { momentToIndiaTime } from '@radcore/lib-common';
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
const ADMIN = 'admin';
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

  it('clocks in and out, marks a late one, lets the manager correct with a reason, and hides the person from strangers', async () => {
    // A shift that began at midnight, with no allowance, so any clock-in after 00:00 India time is late.
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.settings (key, value) select k, v::json from p, (values ('hr.shift_start', '"00:00"'), ('hr.late_after_minutes', '0')) s(k, v)
      on conflict (key) do update set value = excluded.value`);
    const boss = await staff('stores');
    const worker = await staff('stores', boss.employee);
    const stranger = await staff('stores');
    let today = '';
    let month = '';
    let minutes = 0;
    await serve(worker.principal, async (call) => {
      expect((await call('GET', `/me/clock${q({})}`)).body).toMatchObject({ linked: true, clockIn: null });
      expect((await call('POST', '/me/clock', { direction: 'out' })).body['code']).toBe('not_clocked_in');
      expect((await call('POST', '/me/clock', { direction: 'in' })).status).toBe(200);
      expect((await call('POST', '/me/clock', { direction: 'in' })).body['code']).toBe('clocked_in');
      expect((await call('POST', '/me/clock', { direction: 'out' })).status).toBe(200);
      const now = (await call('GET', `/me/clock${q({})}`)).body;
      // The server's own clock, as it recorded the clock-in (a test never reads the run date).
      const at = momentToIndiaTime(now['clockIn'] as string);
      today = at.slice(0, 10);
      month = today.slice(0, 7);
      minutes = Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
      expect(now['clockOut']).not.toBeNull();
      expect(now['late']).toBe(minutes > 0);
      // Out within seconds of in is under the half-day hours: a half day, counted in the month.
      expect((await call('GET', `/hr/attendance${q({ month })}`)).body['items']).toEqual([expect.objectContaining({ id: worker.employee, halfDay: 1, present: 0 })]);
      const own = (await call('POST', '/hr/attendance/corrections', { employeeId: worker.employee, day: today, status: 'present', late: false, reason: 'Own' }));
      expect(own.body['code']).toBe('own_attendance');
    });
    await serve(stranger.principal, async (call) => {
      expect((await call('POST', '/hr/attendance/corrections', { employeeId: worker.employee, day: today, status: 'present', late: false, reason: 'Not mine' })).body['code']).toBe('not_your_team');
      // A stranger can't learn when the person joined: the team check comes before the date range.
      expect((await call('POST', '/hr/attendance/corrections', { employeeId: worker.employee, day: '2999-01-01', status: 'present', late: false, reason: 'Probe' })).body['code']).toBe('not_your_team');
      expect((await call('GET', `/hr/attendance/days${q({ employeeId: worker.employee, month })}`)).status).toBe(404);
    });
    await serve(boss.principal, async (call) => {
      expect(((await call('GET', `/hr/attendance${q({ month })}`)).body['items'] as unknown[]).length).toBe(2);
      expect((await call('POST', '/hr/attendance/corrections', { employeeId: worker.employee, day: today, status: 'present', late: false, reason: '' })).status).toBe(400);
      expect((await call('POST', '/hr/attendance/corrections', { employeeId: worker.employee, day: '2999-01-01', status: 'present', late: false, reason: 'Future' })).body['code']).toBe('day_out_of_range');
      expect((await call('POST', '/hr/attendance/corrections', { employeeId: worker.employee, day: today, status: 'present', late: false, reason: 'Forgot to clock out' })).status).toBe(200);
      const shown = (await call('GET', `/hr/attendance/days${q({ employeeId: worker.employee, month })}`)).body as { mayCorrect: boolean; days: { day: string; status: string; source: string; late: boolean; corrections: object[] }[] };
      expect(shown.mayCorrect).toBe(true);
      expect(shown.days.find((d) => d.day === today)).toMatchObject({ status: 'present', source: 'hr',
        late: false, corrections: [expect.objectContaining({ before: 'half_day', after: 'present', beforeLate: minutes > 0, afterLate: false, reason: 'Forgot to clock out' })] });
      // The late mark is cleared by the correction, so the month no longer counts it.
      expect(((await call('GET', `/hr/attendance${q({ month })}`)).body['items'] as { id: string; late: number }[]).find((i) => i.id === worker.employee)?.late).toBe(0);
    });
    // HR's mark wins: the worker's clock won't touch a day HR or the manager marked.
    await serve(worker.principal, async (call) => {
      expect((await call('POST', '/me/clock', { direction: 'in' })).body['code']).toBe('day_marked');
    });
  });

  // ADR-014 §4: half a day of leave leaves the other half to be clocked; a full day of leave refuses a clock-in with its own code.
  it('clocks the worked half beside half a day of leave, and refuses a clock-in on a full day of leave', async () => {
    const [half, full] = [await staff('stores'), await staff('stores')];
    const row = (emp: string, status: string, leaveHalves: number) => su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.attendance_days (employee_id, day, status, source, leave_halves) select $1, (now() at time zone 'Asia/Kolkata')::date, $2, 'hr', $3 from p`, [emp, status, leaveHalves]);
    await row(half.employee, 'absent', 1);
    await row(full.employee, 'leave', 0);
    await serve(full.principal, async (call) => expect([(await call('POST', '/me/clock', { direction: 'in' })).status, (await call('POST', '/me/clock', { direction: 'in' })).body['code']]).toEqual([422, 'on_leave']));
    await serve(half.principal, async (call) => {
      expect((await call('POST', '/me/clock', { direction: 'in' })).status).toBe(200);
      expect((await call('POST', '/me/clock', { direction: 'out' })).status).toBe(200);
    });
    // Out within seconds is under the half-day hours, but the worked half of a leave day is present, and keeps its leave half; no late mark.
    expect((await su.query(`select status, source, leave_halves, late from radcore.attendance_days where employee_id = $1`, [half.employee])).rows)
      .toEqual([{ status: 'present', source: 'clock', leave_halves: 1, late: false }]);
  });

  it('shows a holiday in the month, and only hr:setup adds one', async () => {
    // A month long past, whatever day the suite runs.
    const last = { label: '2026-01' };
    const day = '2026-01-10';
    const worker = await staff('stores');
    await serve(worker.principal, async (call) => {
      expect((await call('POST', '/hr/holidays', { day, name: 'Founders day' })).status).toBe(403);
    });
    const admin = await staff(ADMIN);
    await serve(admin.principal, async (call) => {
      expect((await call('POST', '/hr/holidays', { day, name: 'Founders day' })).status).toBe(200);
      expect((await call('POST', '/hr/holidays', { day, name: 'Again' })).body['code']).toBe('date_taken');
    });
    await serve(worker.principal, async (call) => {
      const shown = (await call('GET', `/hr/attendance/days${q({ employeeId: worker.employee, month: last.label })}`)).body as { days: { day: string; status: string }[] };
      expect(shown.days.find((d) => d.day === day)?.status).toBe('holiday');
    });
  });
});
