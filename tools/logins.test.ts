// RAD-24 (M1-06, RC-003, RC-193, ADR-005 §7c): the three logins on a real PostgreSQL. The owner owns everything the
// migrations made; the app login reads and writes rows but changes no structure and rewrites no ledger; the read-only
// login only reads. Each test acts as a login with SET ROLE inside a transaction it rolls back, so it leaves nothing.
import { randomBytes } from 'node:crypto';
import { loadConfig } from '@radcore/lib-platform';
// The full pg-boss queue, to send to it directly as an operator; the apps' queue can't (RAD-44).
import { createJobQueue } from '../packages/lib-platform/src/db/client.ts';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { describe, expect, it } from 'vitest';

// A superuser on the test database, so each test can switch between the three logins.
const url = process.env['TEST_DATABASE_SUPERUSER_URL'];
// What every other database test gets: the runtime login (tools/test-database.ts).
const appUrl = process.env['TEST_DATABASE_URL'];
// The test server uses trust auth; the settings check wants a password, which the server ignores.
const withPassword = (u: string) => {
  const parsed = new URL(u);
  parsed.password = testPassword();
  return parsed.toString();
};

// ADR-005 §7's append-only tables, exactly.
const APPEND_ONLY = ['journal_entries', 'journal_lines', 'stock_movements', 'unit_events', 'batches',
  'stock_movement_batches', 'payment_allocations', 'credit_applications', 'payment_reminders', 'audit_log', 'access_log', 'event_log', 'webhook_delivery_attempts'];
// Written only by triggers and record_access, never by an INSERT from the app.
const NO_INSERT = ['audit_log', 'access_log', 'event_log'];
const EVERY = 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER';
// RAD-40 (D-20, ADR-005 §7c): every pii('pay') column, as 'table.column', each closed to the read-only login by the
// migration that adds it. M6-03 (RAD-213) added the first: salaries and bank details.
const PAY_COLUMNS: readonly string[] = ['bank_accounts.account_number', 'bank_accounts.holder', 'bank_accounts.ifsc', 'salary_history.basic',
  'salary_history.hra', 'salary_history.other_allowances', 'employees.pan', 'employees.uan', 'employees.esic_number', 'employees.payslip_email'];
// A column whose name says pay must be on that list, so a pay column can't land unlisted and readable.
const PAY_LIKE = '(salar|wage|ctc|gross|net_pay|basic_pay|bank|ifsc|account_number|iban|upi_id)';
// Columns PAY_LIKE matches that aren't pay, as 'table.column', each with its reason, such as an invoice's
// gross_amount or a payment's bank_account_id: business data the read-only login keeps (the architect and the auditor
// on #156). The test skips them.
const NOT_PAY: Readonly<Record<string, string>> = {
  'esic_rates.wage_limit': 'the ESIC wage limit, a statutory rate and no one’s pay (payroll:setup)',
  'pf_rates.wage_ceiling': 'the PF wage ceiling, a statutory rate and no one’s pay (payroll:setup)',
  'pt_slabs.gross_from': 'a professional tax slab’s lower bound, a statutory table and no one’s pay',
  'pt_slabs.gross_to': 'a professional tax slab’s upper bound, a statutory table and no one’s pay',
};
const PAY_READABLE = `select c.table_name || '.' || c.column_name as col,
    has_column_privilege('radcore_read', format('radcore.%I', c.table_name), c.column_name, 'SELECT') as readable
  from information_schema.columns c join pg_catalog.pg_class r on r.relname = c.table_name
  join pg_catalog.pg_namespace n on n.oid = r.relnamespace and n.nspname = c.table_schema
  where c.table_schema = 'radcore' and r.relkind in ('r', 'p') and not r.relispartition
    and (c.column_name ~ '${PAY_LIKE}' or c.table_name || '.' || c.column_name = any($1))
  order by 1`;

// Anything in radcore a login could reach that it must not:
// - an append-only table the app can update, delete or truncate, or a log it can insert into;
// - a view the app can write through (a simple view writes as its owner);
// - a partition either login holds any privilege on. Rows go through the parent, so a partition has no grants: the
//   owner's default privileges would otherwise let the app insert straight into an audit_log partition the top-up made.
const EXPOSED = `
  select c.relname from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'radcore' and (
    (c.relname = any($1) and has_table_privilege('radcore_app', c.oid, 'UPDATE, DELETE, TRUNCATE'))
    or (c.relname = any($2) and has_table_privilege('radcore_app', c.oid, 'INSERT'))
    or (c.relkind in ('v', 'm') and has_table_privilege('radcore_app', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE'))
    or (c.relispartition and (has_table_privilege('radcore_app', c.oid, '${EVERY}')
      or has_table_privilege('radcore_read', c.oid, '${EVERY}'))))
  order by 1`;

async function inRollback(fn: (c: pg.Client) => Promise<void>) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('begin');
    await fn(c);
  } finally {
    await c.query('rollback');
    await c.end();
  }
}

// The SQLSTATE a statement fails with, or 'ok'. It runs under a savepoint, so the transaction goes on.
async function outcome(c: pg.Client, text: string): Promise<string> {
  await c.query('savepoint s');
  try {
    await c.query(text);
    await c.query('release savepoint s');
    return 'ok';
  } catch (error) {
    await c.query('rollback to savepoint s');
    return (error as { code?: string }).code ?? 'unknown';
  }
}
// One after another: each statement's savepoint must close before the next opens.
async function outcomes(c: pg.Client, statements: Record<string, string>): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const [name, text] of Object.entries(statements)) result[name] = await outcome(c, text);
  return result;
}

const DENIED = '42501';

describe.skipIf(!url)('the three logins', () => {
  it('are three plain logins, none a superuser or able to make roles or databases', async () => {
    await inRollback(async (c) => {
      const { rows } = await c.query(`select rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls,
        rolreplication from pg_roles where rolname = any($1) order by rolname`, [['radcore_app', 'radcore_owner', 'radcore_read']]);
      const plain = { rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolreplication: false };
      expect(rows).toEqual([{ rolname: 'radcore_app', ...plain }, { rolname: 'radcore_owner', ...plain },
        { rolname: 'radcore_read', ...plain }]);
    });
  });

  it('give the owner the database and everything the migrations made', async () => {
    await inRollback(async (c) => {
      const { rows } = await c.query(`
        select pg_get_userbyid(datdba) as owner from pg_database where datname = current_database()
        union select pg_get_userbyid(nspowner) from pg_namespace where nspname in ('radcore', 'pgboss', 'drizzle', 'ratelimit')
        union select pg_get_userbyid(c.relowner) from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname in ('radcore', 'pgboss', 'drizzle', 'ratelimit')`);
      expect(rows).toEqual([{ owner: 'radcore_owner' }]);
    });
  });

  // ADR-005 §7c (RAD-47): pg_trgm's functions keep PUBLIC's EXECUTE, so what closes them is that neither login may
  // use the schema they live in.
  it('keep pg_trgm in radcore_ext, which neither login may use', async () => {
    await inRollback(async (c) => {
      const { rows } = await c.query(`select n.nspname as schema, pg_get_userbyid(n.nspowner) as owner,
        has_schema_privilege('radcore_app', n.oid, 'USAGE') as app, has_schema_privilege('radcore_read', n.oid, 'USAGE') as read
        from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_trgm'`);
      expect(rows).toEqual([{ schema: 'radcore_ext', owner: 'radcore_owner', app: false, read: false }]);
    });
  });

  // The ticket's proof, on the real journal_lines (RAD-86, migration 0034). ADR-005 §7's triggers refuse the owner's
  // own UPDATE and DELETE too (tools/journal.test.ts); a line's insert goes with its entry, there.
  it("the app login can't drop, alter or delete a journal line (RC-003)", async () => {
    await inRollback(async (c) => {
      await c.query('set local role radcore_app');
      expect(await outcomes(c, {
        select: 'select * from radcore.journal_lines',
        update: 'update radcore.journal_lines set debit = 0',
        delete: 'delete from radcore.journal_lines',
        truncate: 'truncate radcore.journal_lines',
        alter: 'alter table radcore.journal_lines add column note text',
        drop: 'drop table radcore.journal_lines',
      })).toEqual({ select: 'ok', update: DENIED, delete: DENIED, truncate: DENIED, alter: DENIED, drop: DENIED });
    });
  });

  it('the app login makes no structure anywhere, and no temporary table', async () => {
    await inRollback(async (c) => {
      const [view] = (await c.query<{ name: string }>(`select c.relname as name from pg_class c
        join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'radcore' and c.relkind = 'v' order by 1 limit 1`)).rows;
      await c.query('set local role radcore_app');
      expect(await outcomes(c, {
        table: 'create table radcore.t (x int)',
        publicTable: 'create table public.t (x int)',
        queueTable: 'create table pgboss.t (x int)',
        schema: 'create schema t',
        temp: 'create temp table audit_log (x int)',
        fn: 'create function radcore.f() returns int language sql as $$ select 1 $$',
        alterView: `alter view radcore.${view?.name ?? ''} rename to t`,
        dropView: `drop view radcore.${view?.name ?? ''}`,
      })).toEqual({ table: DENIED, publicTable: DENIED, queueTable: DENIED, schema: DENIED, temp: DENIED, fn: DENIED,
        alterView: DENIED, dropView: DENIED });
    });
  });

  it('the read-only login reads, and writes nothing (RC-193)', async () => {
    await inRollback(async (c) => {
      await c.query('set local role radcore_owner');
      await c.query('create table radcore.notes (id int primary key)');
      await c.query('insert into radcore.notes values (1)');
      await c.query('set local role radcore_read');
      expect(await outcomes(c, {
        select: 'select * from radcore.notes',
        insert: 'insert into radcore.notes values (2)',
        update: 'update radcore.notes set id = 3',
        delete: 'delete from radcore.notes',
        queue: 'select * from pgboss.job',
        // RAD-65: not even the ciphertexts.
        secrets: 'select * from radcore.secrets',
        // RAD-44: job payloads may be personal (a reset address).
        outbox: 'select * from radcore.jobs_outbox',
        // RAD-45: webhook payloads may be personal.
        deliveries: 'select * from radcore.webhook_deliveries',
        // RAD-41: a link, yes; its token's hash, never.
        links: 'select id, action, record_id, expires_at from radcore.public_links',
        linkHashes: 'select token_hash from radcore.public_links',
        temp: 'create temp table t (x int)',
      })).toEqual({ select: 'ok', insert: DENIED, update: DENIED, delete: DENIED, queue: DENIED, secrets: DENIED, outbox: DENIED, deliveries: DENIED,
        links: 'ok', linkHashes: DENIED, temp: DENIED });
    });
  });

  it('leave no append-only table, log, view or partition open to the app or read-only login', async () => {
    await inRollback(async (c) => {
      const exposed = async () => (await c.query<{ relname: string }>(EXPOSED, [APPEND_ONLY, NO_INSERT])).rows.map((r) => r.relname);
      expect(await exposed()).toEqual([]);
      // The check finds each of them made without its revokes, the way the owner's default privileges leave them.
      await c.query('set local role radcore_owner');
      // A real ledger (RAD-93) given back an UPDATE, and a view over another (RAD-86) left writable. Real tables, so no
      // later ledger's migration collides with a stand-in.
      await c.query('grant update on radcore.stock_movements to radcore_app');
      await c.query('create view radcore.journal_view as select * from radcore.journal_entries');
      // The real audit_log (RAD-30) given back an INSERT, and a month added without its revokes.
      await c.query('grant insert on radcore.audit_log to radcore_app');
      await c.query("create table radcore.audit_log_2099_01 partition of radcore.audit_log for values from ('2099-01-01') to ('2099-02-01')");
      await c.query("create table radcore.audit_log_2099_02 partition of radcore.audit_log for values from ('2099-02-01') to ('2099-03-01')");
      await c.query('revoke all on radcore.audit_log_2099_02 from radcore_app, radcore_read');
      expect(await exposed()).toEqual(['audit_log', 'audit_log_2099_01', 'journal_view', 'stock_movements']);
    });
  });

  it("closes every pay column to the read-only login, and finds one left off the list or readable (RAD-40, D-20)", async () => {
    await inRollback(async (c) => {
      // A pay-like column that isn't listed, or a listed one the read-only login can read; NOT_PAY's are skipped.
      const problems = async (listed: readonly string[], notPay: Readonly<Record<string, string>>) =>
        (await c.query<{ col: string; readable: boolean }>(PAY_READABLE, [listed])).rows
          .filter((r) => notPay[r.col] === undefined && (!listed.includes(r.col) || r.readable));
      expect(await problems(PAY_COLUMNS, NOT_PAY)).toEqual([]);
      // The check finds a pay column made the way the owner's default privileges leave it, then closed column by column.
      await c.query('set local role radcore_owner');
      await c.query('create table radcore.t_payslips (id int primary key, net_pay numeric, note text)');
      expect(await problems(PAY_COLUMNS, NOT_PAY)).toEqual([{ col: 't_payslips.net_pay', readable: true }]);
      await c.query('revoke select on radcore.t_payslips from radcore_read');
      await c.query('grant select (id, note) on radcore.t_payslips to radcore_read');
      expect(await problems([...PAY_COLUMNS, 't_payslips.net_pay'], NOT_PAY)).toEqual([]);
      // A false match is named in NOT_PAY with its reason, and stays readable.
      await c.query('create table radcore.t_invoices (id int primary key, gross_amount numeric)');
      expect(await problems([...PAY_COLUMNS, 't_payslips.net_pay'], NOT_PAY)).toEqual([{ col: 't_invoices.gross_amount', readable: true }]);
      expect(await problems([...PAY_COLUMNS, 't_payslips.net_pay'], { ...NOT_PAY, 't_invoices.gross_amount': 'an invoice total, not pay' })).toEqual([]);
    });
  });

  // ADR-004 §2: the worker runs pg-boss as the app login, through lib-platform's own queue settings. Rebuilding the
  // job indexes needs their owner, so it's off there (reindex: false) and an owner task instead.
  it("runs pg-boss's queue work and maintenance as the app login", async () => {
    const boss = createJobQueue(loadConfig(testSettings({ DATABASE_URL: withPassword(appUrl ?? '') }), 'worker').database,
      { info: () => undefined, error: () => undefined });
    const errors: unknown[] = [];
    boss.on('error', (e) => errors.push(e));
    const queue = `test.logins-${randomBytes(4).toString('hex')}`;
    await boss.start();
    try {
      expect((await boss.getDb().executeSql('select current_user as login')).rows).toEqual([{ login: 'radcore_app' }]);
      await boss.createQueue(queue);
      const id = await boss.send(queue, { n: 1 });
      const [job] = await boss.fetch(queue);
      expect(job?.id).toBe(id);
      await boss.complete(queue, id ?? '');
      await boss.supervise(queue);
      expect((await boss.getJobById(queue, id ?? ''))?.state).toBe('completed');
      await boss.deleteQueue(queue);
    } finally {
      await boss.stop({ graceful: false });
    }
    expect(errors).toEqual([]);
  });
});
