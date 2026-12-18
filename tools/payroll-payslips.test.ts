// RAD-218 (ADR-014 §9, D-20) on a real PostgreSQL over real HTTP: a person finds their own payslips of paid months in My work,
// shares one by a link and prints it; nobody else gets it (not_found, never forbidden); a revoked link and an unpaid month's
// payslip are dead; the bank list totals the net pay, leaves out nil pay and names a person with no account. Months are made
// in the table (the engine has its own test): this file is about who may see what.
import { randomBytes, randomUUID } from 'node:crypto';
import { createPrintPool, createSecrets, loadConfig, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import payroll from '../apps/api/src/routes/payroll.ts';
import print from '../apps/api/src/routes/print.ts';
import { principalFor } from '../packages/lib-platform/src/auth/principal.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ DATABASE_URL: `postgres://radcore:${testPassword()}@127.0.0.1:1/radcore` }), 'api');
const ORIGIN = config().publicOrigin;
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SYSTEM: Principal = { kind: 'system', name: 'test', permissions: [] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
type Res = { status: number; body: Record<string, unknown> & { items?: Record<string, unknown>[] } };
type Call = (method: string, path: string, body?: object) => Promise<Res>;

describe.skipIf(!url || !superUrl)('payslips and the bank list', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  const printing = createPrintPool({ size: 1 });
  afterAll(async () => {
    await printing.close();
    await pool.end();
    await su.end();
  });

  async function serve<T>(principal: Principal, fn: (call: Call) => Promise<T>): Promise<T> {
    const app = createApp(config(), { info: () => undefined, error: () => undefined }, { db, authenticate: async () => principal, routes: [...payroll, ...print.filter((r) => r.contract.path.includes('payslips'))], secrets: createSecrets(config().secrets) });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      return await fn(async (method, path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } });
        return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? (await res.json()) as Res['body'] : {} };
      });
    } finally {
      await server.stop();
    }
  }
  const asSystem = (sql: string, args: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${sql}`, args);
  async function user(role: string): Promise<{ principal: Principal; id: string }> {
    const { rows } = await asSystem(`insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, $2, 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), $3 from p returning id`, [`${role}.${tag().toLowerCase()}@example.in`, `Slip ${role}`, role]);
    const id = (rows[0] as { id: string }).id;
    return { principal: (await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, id))) ?? SYSTEM, id };
  }
  async function employee(userId: string | null, net: string, account: boolean): Promise<{ id: string; slip: (month: string) => Promise<string> }> {
    const { rows } = await asSystem(`insert into radcore.employees (code, name, user_id) select $1, $2, $3 from p returning id`, [`SL-${tag()}`, `Slip ${tag()}`, userId]);
    const id = (rows[0] as { id: string }).id;
    if (account) {
      await asSystem(`insert into radcore.bank_accounts (employee_id, from_date, holder, account_number, ifsc, status, live_from)
        select $1, '2000-01-01', 'Holder', '123456789012', 'SBIN0001234', 'approved', '2000-01-01' from p`, [id]);
    }
    return { id, slip: async (month) => {
      const m = await asSystem(`select id from radcore.payroll_months where month = $1 and kind = 'regular'`, [month]);
      const { rows: r } = await asSystem(`insert into radcore.payslips (month_id, employee_id, paid_halves, basic, hra, other_allowances, net)
        select $1, $2, 60, $3, 0, 0, $3 from p returning id`, [(m.rows[0] as { id: string }).id, id, net]);
      return (r[0] as { id: string }).id;
    } };
  }
  const month = (m: string, status: string) => asSystem(`insert into radcore.payroll_months (month, status, rules, prepared_by)
    select $1, $2, '{}'::json, 'x' from p on conflict (month) where employee_id is null do update set status = excluded.status`, [m, status]);

  it('gives a person only their own payslips, by link, in print and in My work, and the bank list its total', async () => {
    await month('2031-03', 'paid');
    await month('2031-04', 'approved');
    const me = await user('accounts');
    const other = await user('accounts');
    const admin = await user('admin');
    const mine = await employee(me.id, '31000.50', true);
    const theirs = await employee(other.id, '20000.00', true);
    const nobody = await employee(null, '15000.00', false);
    const nil = await employee(null, '0.00', true);
    const mySlip = await mine.slip('2031-03');
    const theirSlip = await theirs.slip('2031-03');
    await nobody.slip('2031-03');
    await nil.slip('2031-03');
    const unpaid = await mine.slip('2031-04');

    const token = await serve(me.principal, async (call) => {
      const list = await call('GET', '/me/payslips');
      expect(list.body.items?.map((i) => i['id'])).toEqual([mySlip]);
      expect((await call('GET', `/payroll/payslips/${mySlip}/pdf?input=${encodeURIComponent(JSON.stringify({ paper: 'a4' }))}`)).status).toBe(200);
      // Someone else's, and one of an unpaid month, are not there: nothing is said about them.
      expect((await call('POST', `/me/payslips/${theirSlip}/links`, {})).status).toBe(404);
      expect((await call('POST', `/me/payslips/${unpaid}/links`, {})).status).toBe(404);
      expect((await call('GET', `/payroll/payslips/${theirSlip}/pdf?input=${encodeURIComponent(JSON.stringify({ paper: 'a4' }))}`)).status).toBe(404);
      expect((await call('GET', `/payroll/months/${randomUUID()}/bank-list`)).status).toBe(403);
      const shared = await call('POST', `/me/payslips/${mySlip}/links`, {});
      expect(shared.status).toBe(200);
      return String(shared.body['path']).split('#token=')[1] ?? '';
    });
    await serve(other.principal, async (call) => {
      expect((await call('POST', `/me/payslips/${mySlip}/links`, {})).status).toBe(404);
      expect((await call('GET', `/me/payslips/${mySlip}/links`)).status).toBe(404);
    });
    await serve(SYSTEM, async (call) => {
      const view = await call('POST', '/l/payslip', { token });
      expect(view.status).toBe(200);
      expect(view.body['net']).toBe('31000.50');
      expect((await call('POST', '/l/payslip', { token: `${token}x` })).status).toBe(404);
    });
    await serve(me.principal, async (call) => {
      const links = await call('GET', `/me/payslips/${mySlip}/links`);
      expect(links.body.items).toHaveLength(1);
      expect((await call('DELETE', `/me/payslips/${mySlip}/links/${String(links.body.items?.[0]?.['id'])}`)).status).toBe(200);
    });
    await serve(SYSTEM, async (call) => expect((await call('POST', '/l/payslip', { token })).status).toBe(404));

    await serve(admin.principal, async (call) => {
      const { rows } = await asSystem(`select id from radcore.payroll_months where month in ('2031-03','2031-04') order by month`);
      const [paid, approved] = rows.map((r) => (r as { id: string }).id);
      const list = await call('GET', `/payroll/months/${paid}/bank-list`);
      expect(list.status).toBe(200);
      // Nil pay is left out, a person with no account is named, and the total is the listed net pay.
      expect(list.body['total']).toBe('51000.50');
      expect(list.body.items).toHaveLength(2);
      expect(list.body.items?.every((i) => i['paid'] === false)).toBe(true);
      // A changed account is the one paid today, not the one in force at the month's end.
      await asSystem(`insert into radcore.bank_accounts (employee_id, from_date, holder, account_number, ifsc, status, live_from)
        select employee_id, '2001-01-01', 'New', '999999999999', 'HDFC0001234', 'approved', '2001-01-01' from radcore.bank_accounts, p where holder = 'Holder' and employee_id = $1`, [mine.id]);
      expect((await call('GET', `/payroll/months/${paid}/bank-list`)).body.items?.map((i) => i['accountNumber'])).toContain('999999999999');
      expect(list.body['skipped']).toHaveLength(1);
      expect((await call('GET', `/payroll/months/${approved}/bank-list`)).status).toBe(200);
    });
    await month('2031-05', 'open');
    await serve(admin.principal, async (call) => {
      const { rows } = await asSystem(`select id from radcore.payroll_months where month = '2031-05'`);
      expect((await call('GET', `/payroll/months/${String((rows[0] as { id: string }).id)}/bank-list`)).status).toBe(422);
    });
  });
});
