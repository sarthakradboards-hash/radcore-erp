// RAD-219 (ADR-014 §10, D-12) on a real PostgreSQL over real HTTP: an exit is recorded by HR; the sign-in goes off after the last
// day (at once for a past one, else by the nightly job); open tasks and jobs are freed; the final settlement (salary to the last
// day, leave paid out, the advance taken in full) is prepared by one person and approved by another; and the history stays. Dates are fixed and past.
import { applyDueExits } from '@radcore/lib-hr';
import { releaseLeaverTasks } from '@radcore/lib-ops';
import { releaseLeaverJobs } from '@radcore/lib-service';
import { randomUUID } from 'node:crypto';
import { type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';
import { WRITE, HR, tag, q, type Slip, payrollWorld } from './hr-world.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];

describe.skipIf(!adminUrl)('leaving the company', () => {
  // Its own database: approving a regular month closes it for the whole company and takes in everyone employed then, which
  // would reach into the other files' months (they share the run's database).
  // RC-222: no shared `let`; set once in beforeAll, as ageing's.
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = { query: <R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, args?: unknown[]) => made(own.su).query<R>(sql, args) };
  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.drop = fresh.drop;
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    own.db = createDatabase(own.pool);
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const { serve, asSystem, quiet, person, employee, presentAll, confirmRules, cash, linesOf, slipsOf, approve, books } = payrollWorld(() => made(own.db), su);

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

    // A future last day records the exit but leaves the person on until the day has passed. HR alone can't record one for someone
    // with a sign-in, least of all an admin's: the night's job would switch it off.
    const chief = await employee('Chief C', [['2025-04-01', '1000.00', '0.00', '0.00']]);
    const boss = await person('admin');
    await asSystem(`update radcore.employees set user_id = $1 from p where id = $2`, [boss.id, chief]);
    await serve(HR, async (call) => {
      expect((await call('POST', `/hr/employees/${chief}/exit`, { id: chief, kind: 'termination', lastDay: '2025-11-10' })).body['code']).toBe('exit_needs_admin');
    });
    await serve(maker.principal, async (call) => expect((await call('POST', `/hr/employees/${chief}/exit`, { id: chief, kind: 'termination', lastDay: '2099-01-01' })).status).toBe(200));
    await serve(boss.principal, async (call) => expect((await call('POST', `/hr/employees/${chief}/exit/withdraw`, { id: chief })).body['code']).toBe('own_account'));
    await serve(HR, async (call) => expect((await call('POST', `/hr/employees/${chief}/exit/withdraw`, { id: chief })).body['code']).toBe('exit_needs_admin'));
    // Marked inactive by hand with the sign-in still on: the night's job switches it off all the same.
    await asSystem(`update radcore.employees set active = false, exit_on = '2025-11-10' from p where id = $1`, [chief]);
    await serve(maker.principal, async (call) => {
      expect((await call('POST', `/hr/employees/${e}/exit`, { id: e, kind: 'resignation', lastDay: '2025-03-01' })).body['code']).toBe('exit_before_joined');
      const far = await call('POST', `/hr/employees/${e}/exit`, { id: e, kind: 'resignation', lastDay: '2099-01-01', reason: 'Moving away' });
      expect([far.status, far.body['applied']]).toEqual([200, false]);
      // Taken back before it takes effect, then recorded again.
      expect((await call('POST', `/hr/employees/${e}/exit/withdraw`, { id: e })).status).toBe(200);
      expect((await call('POST', `/hr/employees/${e}/exit/withdraw`, { id: e })).body['code']).toBe('no_exit');
      expect((await call('POST', `/hr/employees/${e}/exit`, { id: e, kind: 'resignation', lastDay: '2099-01-01', reason: 'Moving away' })).status).toBe(200);
      expect((await call('POST', `/hr/employees/${e}/exit`, { id: e, kind: 'termination', lastDay: '2025-11-10' })).body['code']).toBe('exit_recorded');
    });
    expect(await status()).toEqual({ user: 'active', active: true });
    // The date comes round: the nightly job switches them and their sign-in off, and does it once.
    await asSystem(`update radcore.employees set exit_on = '2025-11-10' from p where id = $1`, [e]);
    const night: Principal = { kind: 'system', name: 'night', permissions: ['tasks:write', 'jobs:assign'] };
    await runInTransaction(made(own.db), WRITE, night, randomUUID(), (ctx) => applyDueExits(ctx));
    await runInTransaction(made(own.db), WRITE, night, randomUUID(), (ctx) => applyDueExits(ctx));
    expect(await status()).toEqual({ user: 'disabled', active: false });
    expect((await su.query(`select status from radcore.users where id = (select user_id from radcore.employees where id = $1)`, [chief])).rows).toEqual([{ status: 'disabled' }]);
    await serve(maker.principal, async (call) => expect((await call('POST', `/hr/employees/${e}/exit/withdraw`, { id: e })).body['code']).toBe('exit_applied'));
    // Their open task and job are freed for someone to take, and the history is kept.
    await runInTransaction(made(own.db), WRITE, night, randomUUID(), (ctx) => releaseLeaverTasks(ctx));
    await runInTransaction(made(own.db), WRITE, night, randomUUID(), (ctx) => releaseLeaverJobs(ctx));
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
    // Only the leaver's November is closed: another person's day in it still changes.
    const other = await employee('Other O', [['2025-04-01', '30000.00', '0.00', '0.00']]);
    const fix = (who: string) => ({ employeeId: who, day: '2025-11-20', status: 'present', late: false, reason: 'Missed clock-in' });
    await serve((await person('hr')).principal, async (call) => {
      expect((await call('POST', '/hr/attendance/corrections', fix(other))).status).toBe(200);
      expect((await call('POST', '/hr/attendance/corrections', fix(e))).body['code']).toBe('month_closed');
    });
    // The final came first: the regular run of its month leaves the leaver out.
    await serve(maker.principal, async (call) => {
      const made = await call('POST', '/payroll/months', { month: '2025-11' });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const ids = (await slipsOf(call, made.body['id'] as string)).map((x) => x.employeeId);
      expect([ids.includes(e), ids.includes(other)]).toEqual([false, true]);
    });
    // The leaver's attendance, pay and exit all stay readable by HR and pay: nothing is deleted.
    await serve((await person('hr')).principal, async (call) => {
      const days = await call('GET', `/hr/attendance/days${q({ employeeId: e, month: '2025-11' })}`);
      expect([days.status, (days.body['days'] as unknown[]).length]).toEqual([200, 10]);
      const profile = await call('GET', `/hr/employees/${e}${q({ id: e })}`);
      expect(profile.body['exit']).toEqual({ kind: 'resignation', lastDay: '2025-11-10', reason: 'Moving away' });
    });
    expect(Number(((await su.query(`select count(*) from radcore.payslips p join radcore.payroll_months m on m.id = p.month_id where m.employee_id = $1`, [e])).rows[0] as { count: string }).count)).toBe(1);
  });

  it('refuses to pay an exit month twice, takes every advance, says what the pay doesn’t cover and gives a leaver no new one', async () => {
    await quiet();
    await books();
    await confirmRules();
    const [maker, owner] = [await person('admin'), await person('owner')];
    const paid = await employee('Paid P', [['2025-04-01', '31000.00', '0.00', '0.00']]);
    const short = await employee('Short S', [['2025-04-01', '3100.00', '0.00', '0.00']]);
    await presentAll(paid, '2025-12-01', '2025-12-31');
    await presentAll(short, '2025-12-01', '2025-12-10');
    // The regular month goes first, with both still on.
    const month = await serve(maker.principal, async (call) => (await call('POST', '/payroll/months', { month: '2025-12' })).body['id'] as string);
    await serve(owner.principal, async (call) => expect((await approve(call, month)).status).toBe(200));
    await serve(maker.principal, async (call) => {
      expect((await call('POST', `/hr/employees/${paid}/exit`, { id: paid, kind: 'resignation', lastDay: '2025-12-20' })).body['applied']).toBe(true);
      const again = await call('POST', '/payroll/finals', { employeeId: paid });
      expect([again.status, again.body['code']]).toEqual([422, 'already_paid']);
    });
    // An advance given after the last day is still taken, as far as the pay goes; the rest is said.
    await asSystem(`insert into radcore.salary_advances (employee_id, given_on, amount, per_month, entry_id) select $1, '2025-12-15', '5000.00', '100.00', $2 from p`, [short, randomUUID()]);
    await serve(owner.principal, async (call) => expect((await call('POST', `/payroll/months/${month}/reopen`, { id: month, reason: 'Leaver' })).status).toBe(200));
    // Prepared again while they are still in it.
    await serve(maker.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2025-12' })).status).toBe(200));
    await serve(maker.principal, async (call) => {
      expect((await call('POST', `/hr/employees/${short}/exit`, { id: short, kind: 'resignation', lastDay: '2025-12-10' })).body['applied']).toBe(true);
      const made = await call('POST', '/payroll/finals', { employeeId: short });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      // 10 of December's 31 days at 3,100 = 1,000: all of it goes to the 5,000 advance, and 4,000 is still owed.
      expect(made.body['advanceLeft']).toBe('4000.00');
      const s = (await slipsOf(call, made.body['id'] as string))[0];
      expect([s?.advanceRecovered, s?.net]).toEqual(['1000.00', '0.00']);
      // What is still owed is kept with the settlement, for the approver and anyone reading it later.
      const kept = await call('GET', `/payroll/months/${made.body['id'] as string}${q({ id: made.body['id'] as string })}`);
      expect(kept.body['settlement']).toEqual({ advanceLeft: '4000.00', overpaidDays: '0' });
      const more = await call('POST', '/payroll/advances', { employeeId: short, amount: '10.00', perMonth: '10.00', accountId: await cash() });
      expect([more.status, more.body['code']]).toEqual([422, 'exit_recorded']);
    });
    // That month was prepared while they were still in it: it can't be approved with their slip beside the final.
    await serve(owner.principal, async (call) => expect((await approve(call, month)).body['code']).toBe('prepare_stale'));
    // Run again, their old slip is zeroed and the month can be approved beside the final.
    await serve(maker.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2025-12' })).status).toBe(200));
    await serve(owner.principal, async (call) => expect((await approve(call, month)).status).toBe(200));
  });

  it('settles only leave and advances when the exit month is already paid, says what was overpaid, and pays a month someone left after', async () => {
    await quiet();
    await books();
    await confirmRules();
    const [maker, owner, payer] = [await person('admin'), await person('owner'), await person('admin')];
    const late = await employee('Late L', [['2025-04-01', '31000.00', '0.00', '0.00']]);
    const after = await employee('After A', [['2025-04-01', '3100.00', '0.00', '0.00']]);
    for (const [from, to] of [['2026-01-01', '2026-01-31'], ['2026-02-01', '2026-02-28'], ['2026-03-01', '2026-03-31']] as const) await presentAll(late, from, to);
    await presentAll(after, '2026-03-01', '2026-03-31');
    await asSystem(`insert into radcore.salary_advances (employee_id, given_on, amount, per_month, entry_id) select $1, '2025-12-31', '1000.00', '100.00', $2 from p`, [late, randomUUID()]);
    const type = (await asSystem(`insert into radcore.leave_types (name, paid, days_a_year, encashed) select $1, true, 12, true from p returning id`, [`EL ${tag()}`])).rows[0] as { id: string };
    await asSystem(`insert into radcore.leave_ledger (employee_id, type_id, day, halves, why, period) select $1, $2, '2025-12-31', 4, 'accrual', '2025-12' from p`, [late, type.id]);
    const run = async (month: string) => {
      const id = await serve(maker.principal, async (call) => (await call('POST', '/payroll/months', { month })).body['id'] as string);
      await serve(owner.principal, async (call) => expect((await approve(call, id)).status).toBe(200));
      return id;
    };
    for (const month of ['2026-01', '2026-02']) {
      const id = await run(month);
      await serve(payer.principal, async (call) => expect((await call('POST', `/payroll/months/${id}/payments`, { id, accountId: await cash() })).status).toBe(200));
    }
    const march = await run('2026-03');
    await serve(maker.principal, async (call) => {
      expect((await call('POST', `/hr/employees/${late}/exit`, { id: late, kind: 'resignation', lastDay: '2026-01-20' })).body['applied']).toBe(true);
      // March is approved with nobody paid: it can still be reopened, so it must be.
      expect((await call('POST', '/payroll/finals', { employeeId: late })).body['code']).toBe('already_paid');
    });
    await serve(owner.principal, async (call) => expect((await call('POST', `/payroll/months/${march}/reopen`, { id: march, reason: 'Leaver' })).status).toBe(200));
    const final = await serve(maker.principal, async (call) => {
      // A negative adjustment bigger than the leave pay has nothing to come out of.
      expect((await call('POST', '/payroll/finals', { employeeId: late, adjustment: '-5000.00', reason: 'Overpaid' })).body['code']).toBe('pay_short');
      const made = await call('POST', '/payroll/finals', { employeeId: late, adjustment: '-1000.00', reason: 'Overpaid' });
      // 11 days of January after the 20th and all 28 of February were paid.
      expect([made.status, made.body['overpaidDays'], made.body['advanceLeft']]).toEqual([200, '39', '0.00']);
      // No salary days: 2 days of leave at 31,000 / 30, less the adjustment and the 800 the advance still owes.
      const s = (await slipsOf(call, made.body['id'] as string))[0] as Slip & { encashment: string; pfEmployee: string };
      expect([s.paidDays, s.basic, s.encashment, s.advanceRecovered, s.pfEmployee, s.net]).toEqual(['0', '0.00', '2066.67', '800.00', '0.00', '266.67']);
      return made.body['id'] as string;
    });
    await serve(owner.principal, async (call) => {
      expect((await approve(call, final)).status).toBe(200);
      expect((await call('GET', `/payroll/months/${final}${q({ id: final })}`)).body['settlement']).toEqual({ advanceLeft: '0.00', overpaidDays: '39' });
    });
    // Someone who left after March ended, and is already off, is still paid March in full.
    await serve(maker.principal, async (call) => {
      expect((await call('POST', `/hr/employees/${after}/exit`, { id: after, kind: 'resignation', lastDay: '2026-04-03' })).body['applied']).toBe(true);
      const made = await call('POST', '/payroll/months', { month: '2026-03' });
      const s = (await slipsOf(call, made.body['id'] as string)).find((x) => x.employeeId === after);
      expect(s?.paidDays).toBe('31');
    });
    // A month only prepared when someone leaves: stale once, then prepared again and approved.
    const gone = await employee('Gone G', [['2025-04-01', '3100.00', '0.00', '0.00']]);
    await presentAll(gone, '2026-04-01', '2026-04-10');
    const april = await serve(maker.principal, async (call) => (await call('POST', '/payroll/months', { month: '2026-04' })).body['id'] as string);
    await serve(maker.principal, async (call) => {
      expect((await call('POST', `/hr/employees/${gone}/exit`, { id: gone, kind: 'resignation', lastDay: '2026-04-10' })).body['applied']).toBe(true);
      expect((await call('POST', '/payroll/finals', { employeeId: gone })).status).toBe(200);
    });
    await serve(owner.principal, async (call) => expect((await approve(call, april)).body['code']).toBe('prepare_stale'));
    await serve(maker.principal, async (call) => expect((await call('POST', '/payroll/months', { month: '2026-04' })).status).toBe(200));
    await serve(owner.principal, async (call) => expect((await approve(call, april)).status).toBe(200));
  });
});
