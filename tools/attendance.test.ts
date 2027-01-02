// RAD-214 (ADR-014 §4) on a real PostgreSQL over real HTTP: an employee clocks in and out on the server's time and a
// late mark follows the shift setting; their manager (or HR) corrects a day with a reason that keeps before and after;
// a stranger sees nothing of them; a clock never overwrites HR's mark; and holidays show in the month.
import { momentToIndiaTime } from '@radcore/lib-common';
import { describe, expect, it } from 'vitest';
import { url, superUrl, q, hrWorld } from './hr-world.ts';

const ADMIN = 'admin';

describe.skipIf(!url || !superUrl)('attendance', () => {
  const { su, serve, staff } = hrWorld();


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
      // Saying what the day already is corrects nothing, so nothing is kept.
      expect((await call('POST', '/hr/attendance/corrections', { employeeId: worker.employee, day: today, status: 'present', late: false, reason: 'Again' })).body['code']).toBe('nothing_changed');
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
