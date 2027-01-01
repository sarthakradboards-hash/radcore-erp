// RAD-215 (ADR-014 §5) on a real PostgreSQL over real HTTP: leave types come with the D-14 defaults; a person asks for
// leave and their manager approves it (never themself), the balance drops and the register shows it; leave over the balance
// is refused, or goes unpaid by setting; the nightly accrual is exact and once only; and a stranger decides nothing.
import { randomUUID } from 'node:crypto';
import { accrueLeave, accrueMonth } from '../packages/lib-hr/src/index.ts';
import { weeklyOffs } from '../packages/lib-hr/src/services/time-off.ts';
import { type Principal } from '@radcore/lib-platform';
import { runInTransaction } from '@radcore/lib-platform/runtime';
import { describe, expect, it } from 'vitest';
import { url, superUrl, WRITE, tag, q, type Call, hrWorld } from './hr-world.ts';


describe.skipIf(!url || !superUrl)('attendance', () => {
  const { su, db, serve, staff } = hrWorld();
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

  it("follows a person's own weekly off and leave days (D-090), and refuses your own and a closed month", async () => {
    const hrPerson = await staff('hr');
    const worker = await staff('stores', hrPerson.employee);
    const earned = await grant(worker.employee);
    const url = `/hr/employees/${worker.employee}`;
    await serve(hrPerson.principal, async (call) => {
      expect((await call('POST', `/hr/employees/${hrPerson.employee}/weekly-off`, { fromDay: '2026-12-01', weekday: 'tuesday' })).body['code']).toBe('own_time_off');
      expect((await call('POST', `/hr/employees/${hrPerson.employee}/leave-days`, { typeId: earned, days: 366 })).body['code']).toBe('own_time_off');
      expect((await call('POST', `${url}/weekly-off`, { fromDay: '2026-12-01', weekday: 'wednesday' })).status).toBe(200);
      expect((await call('POST', `${url}/leave-days`, { typeId: earned, days: 24 })).status).toBe(200);
      expect((await call('GET', `${url}/time-off${q({ id: worker.employee })}`)).body['offs']).toEqual([{ fromDay: '2026-12-01', weekday: 'wednesday' }]);
    });
    // 2026-12-02 is a Wednesday, now off; Sunday the 6th is a working day.
    await serve(worker.principal, async (call) => {
      const ask = (day: string) => call('POST', '/me/leave', { typeId: earned, fromDay: day, toDay: day, half: false });
      expect((await ask('2026-12-02')).body['code']).toBe('no_working_days');
      expect((await ask('2026-12-06')).status).toBe(200);
      const days = (await call('GET', `/hr/attendance/days${q({ employeeId: worker.employee, month: '2026-12' })}`)).body['days'] as { day: string; status: string }[];
      expect(['2026-12-02', '2026-12-06'].map((d) => days.find((x) => x.day === d)?.status)).toEqual(['weekly_off', 'absent']);
    });
    await runInTransaction(db, WRITE, { kind: 'system', name: 'test', permissions: [] }, randomUUID(), (ctx) => accrueMonth(ctx, '2026-11-30'));
    const got = await su.query<{ halves: number }>(`select halves from radcore.leave_ledger where employee_id = $1 and type_id = $2 and period = '2026-11'`, [worker.employee, earned]);
    expect(got.rows[0]?.halves).toBe(4);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.month_locks (month, closed, employee_id) select '2026-12', true, $1 from p
      on conflict (month, employee_id) where employee_id is not null do update set closed = true`, [worker.employee]);
    await serve(hrPerson.principal, async (call) =>
      expect((await call('POST', `${url}/weekly-off`, { fromDay: '2026-12-15', weekday: null })).body['code']).toBe('month_closed'));
  });

  it('counts leave again at approval when the weekly off has moved, and `company` follows the company day', async () => {
    const hrPerson = await staff('hr');
    const worker = await staff('stores', hrPerson.employee);
    const earned = await grant(worker.employee);
    const ask = (fromDay: string, toDay: string) => serve(worker.principal, async (call) =>
      (await call('POST', '/me/leave', { typeId: earned, fromDay, toDay, half: false })).body['id'] as string);
    const off = (fromDay: string, weekday: string) => serve(hrPerson.principal, async (call) =>
      expect((await call('POST', `/hr/employees/${worker.employee}/weekly-off`, { fromDay, weekday })).status).toBe(200));
    const approve = (id: string) => serve(hrPerson.principal, async (call) => (await call('POST', `/hr/leave/${id}/decision`, { decision: 'approve' })).body);
    const saved = async (id: string) => (await su.query('select halves, unpaid_halves from radcore.leave_requests where id = $1', [id])).rows[0];

    // Friday to Sunday with Sunday off is 2 days; the off moves to Wednesday, so it is 3, all from the balance.
    const more = await ask('2028-03-03', '2028-03-05');
    await off('2028-03-01', 'wednesday');
    expect(await approve(more)).toEqual({});
    expect(await saved(more)).toEqual({ halves: 6, unpaid_halves: 0 });
    // Back to the company's Sunday: fewer days, and none at all for a Sunday alone.
    const fewer = await ask('2028-04-07', '2028-04-09');
    const none = await ask('2028-04-16', '2028-04-16');
    await off('2028-04-01', 'company');
    // The approver's list shows today's count, not the ask's.
    const waiting = await serve(hrPerson.principal, async (call) => (await call('GET', `/hr/leave${q({})}`)).body['items'] as { id: string; halves: number }[]);
    expect([fewer, none].map((id) => waiting.find((w) => w.id === id)?.halves)).toEqual([4, 0]);
    expect(await approve(fewer)).toEqual({});
    expect(await saved(fewer)).toEqual({ halves: 4, unpaid_halves: 0 });
    expect((await approve(none))['code']).toBe('no_working_days');
    // If the company's day moved to Monday, theirs would too: asked with it, as attendance, leave and payroll ask.
    const isOff = await runInTransaction(db, WRITE, { kind: 'system', name: 'test', permissions: [] }, randomUUID(), (ctx) => weeklyOffs(ctx, 'monday', [worker.employee]));
    expect(['2028-04-30', '2028-05-01'].map((d) => isOff(worker.employee, d))).toEqual([false, true]);
  });
});
