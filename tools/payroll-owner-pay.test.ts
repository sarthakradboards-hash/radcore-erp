// RAD-278 (ADR-014 §6): the Owner pays a month of one or two payslips (fewer than min_batch) by their own route, even one they
// approved, never one they prepared. Nobody else uses it, and a larger month never qualifies through what is left of it.
// In a database of its own: a month holds every active employee in it.
import { createDatabase } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q, type Call, payrollWorld } from './hr-world.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];

describe.skipIf(!adminUrl)('the Owner paying a very small month', { timeout: 120_000 }, () => {
  let own: { pool: pg.Pool; su: pg.Pool; db: ReturnType<typeof createDatabase>; drop: () => Promise<void> };
  const su = { query: <R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, args?: unknown[]) => own.su.query<R>(sql, args) };
  const { serve, person, employee, presentAll, confirmRules, cash, setting, slipsOf, approve, books } = payrollWorld(() => own.db, su);
  beforeAll(async () => {
    const made = await freshDatabase(adminUrl ?? '');
    const pool = new pg.Pool({ connectionString: made.appUrl, max: 3 });
    own = { pool, su: new pg.Pool({ connectionString: made.superUrl, max: 1 }), db: createDatabase(pool), drop: made.drop };
  }, 120_000);
  afterAll(async () => {
    await own.pool.end();
    await own.su.end();
    await own.drop();
  });
  const prepare = async (call: Call, month: string) => (await call('POST', '/payroll/months', { month })).body['id'] as string;
  const asOwner = async (call: Call, id: string) => call('POST', `/payroll/months/${id}/owner-payment`, { id, accountId: await cash() });
  const payIt = async (call: Call, id: string, extra: object = {}) => call('POST', `/payroll/months/${id}/payments`, { id, accountId: await cash(), ...extra });
  const row = async (call: Call, id: string) => ((await call('GET', `/payroll/months${q({})}`)).body['items'] as { id: string; status: string; ownerMayPay: boolean }[]).find((m) => m.id === id);
  const may = async (call: Call, id: string) => (await row(call, id))?.ownerMayPay;
  const code = (r: { body: Record<string, unknown> }) => r.body['code'];

  it('pays one or two payslips they approved, and nothing more', async () => {
    await books();
    const [admin, other, owner, accounts] = [await person('admin'), await person('admin'), await person('owner'), await person('accounts')];
    const queued = async (id: string) => (await su.query(`select 1 from radcore.jobs_outbox where name = 'payroll.payslip-email' and data->>'monthId' = $1`, [id])).rowCount;
    // One payslip in June, two in July and August, three in September.
    for (const [name, from] of [['One', '2025-06-01'], ['Two', '2025-07-01'], ['Three', '2025-09-01']] as const) {
      await presentAll(await employee(`Small ${name}`, [[from, '30000.00', '0.00', '0.00']]), from, '2025-09-30');
    }
    await confirmRules();

    for (const [month, count] of [['2025-06', 1], ['2025-07', 2]] as const) {
      const id = await serve(admin.principal, (call) => prepare(call, month));
      await serve(owner.principal, async (call) => expect((await approve(call, id)).status).toBe(200));
      // An Admin holds payroll:approve too, and this one did neither: the route is the Owner's alone.
      await serve(other.principal, async (call) => {
        expect([await may(call, id), code(await asOwner(call, id))]).toEqual([false, 'owner_small_month']);
        expect((await slipsOf(call, id)).length).toBe(count);
      });
      await serve(owner.principal, async (call) => {
        expect((await payIt(call, id)).status).toBe(403); // they still hold no payroll:pay
        expect(await may(call, id)).toBe(true);
        const paid = await asOwner(call, id);
        expect(paid.status, JSON.stringify(paid.body)).toBe(200);
        expect(paid.body['count']).toBe(count);
        expect(await row(call, id)).toMatchObject({ status: 'paid', ownerMayPay: false });
        expect(await queued(id)).toBe(1);
        // Nothing else of paying is theirs.
        const accountId = await cash();
        expect([(await call('POST', '/payroll/advances', { employeeId: id, amount: '100.00', perMonth: '10.00', accountId })).status,
          (await call('POST', '/payroll/statutory-payments', { scheme: 'pf', month, accountId, businessDate: '2026-01-01', challanNumber: 'X1', amount: '1.00' })).status]).toEqual([403, 403]);
      });
    }

    // Prepared by the Owner, approved by an Admin: neither may pay it.
    const own = await serve(owner.principal, (call) => prepare(call, '2025-08'));
    await serve(admin.principal, async (call) => {
      expect((await approve(call, own)).status).toBe(200);
      expect([code(await payIt(call, own)), code(await asOwner(call, own))]).toEqual(['same_person', 'owner_small_month']);
    });
    await serve(owner.principal, async (call) => expect([await may(call, own), code(await asOwner(call, own))]).toEqual([false, 'same_person']));
    // The usual way is unchanged under the minimum: not for Accounts, who can't read pay, but for an Admin who did neither.
    await serve(accounts.principal, async (call) => expect([await may(call, own), code(await payIt(call, own))]).toEqual([false, 'batch_too_small']));
    await serve(other.principal, async (call) => expect((await payIt(call, own)).status).toBe(200));

    // Three payslips, however high min_batch is set, and still three when one is left to pay.
    await setting('payroll.min_batch', '50');
    const big = await serve(admin.principal, (call) => prepare(call, '2025-09'));
    await serve(owner.principal, async (call) => {
      expect((await approve(call, big)).status).toBe(200);
      expect([await may(call, big), code(await asOwner(call, big))]).toEqual([false, 'owner_small_month']);
    });
    await serve(other.principal, async (call) => {
      const two = (await slipsOf(call, big)).slice(0, 2).map((s) => s.id);
      expect((await payIt(call, big, { payslipIds: two })).status).toBe(200);
    });
    await serve(owner.principal, async (call) => expect([await may(call, big), code(await asOwner(call, big))]).toEqual([false, 'owner_small_month']));
  });
});
