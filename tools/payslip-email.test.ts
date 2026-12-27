// RAD-238 (ADR-014 §9, ADR-001 §8) on a real PostgreSQL: paying a month's last batch queues one email job (the month's id, no
// token); the job mails each person their own payslip's link exactly once, also on a retry; a person with no address is skipped
// and named; a month that isn't paid, and a revoked link, open nothing; and the token is in the mail and nowhere else.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { PAYSLIP_EMAIL, payslipEmailJob } from '@radcore/lib-payroll';
import { createSecrets, loadConfig, type Mailer, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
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
type Call = (method: string, path: string, body?: object) => Promise<{ status: number; body: Record<string, unknown> & { items?: Record<string, unknown>[] } }>;

describe.skipIf(!url || !superUrl)('payslip emails', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  const logged: string[] = [];
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  async function serve<T>(principal: Principal, fn: (call: Call) => Promise<T>): Promise<T> {
    const log = { info: (...a: unknown[]) => void logged.push(JSON.stringify(a)), error: (...a: unknown[]) => void logged.push(JSON.stringify(a)) };
    const app = createApp(config(), log as never, { db, authenticate: async () => principal, routes: [...payroll, ...hr], secrets: createSecrets(config().secrets) });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      return await fn(async (method, path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } });
        return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? (await res.json()) as never : {} };
      });
    } finally {
      await server.stop();
    }
  }
  const asSystem = (sql: string, args: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${sql}`, args);
  async function admin(role = 'admin'): Promise<Principal> {
    const { rows } = await asSystem(`insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, 'Slip admin', 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), $2 from p returning id`, [`${role}.${tag().toLowerCase()}@example.in`, role]);
    return (await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, (rows[0] as { id: string }).id))) ?? SYSTEM;
  }
  const monthSeq = { n: 0 };
  /** A regular month of its own, in a year no other test uses, with a payslip of 1000.00 for each address (null: none). */
  async function month(status: string, addresses: (string | null)[]) {
    const label = `${2100 + Math.floor(monthSeq.n / 12)}-${String((monthSeq.n++ % 12) + 1).padStart(2, '0')}`;
    const m = (await asSystem(`insert into radcore.payroll_months (month, status, rules, prepared_by) select $1, $2, '{}'::json, 'x' from p returning id`, [label, status])).rows[0] as { id: string };
    const slips: string[] = [];
    for (const email of addresses) {
      const e = (await asSystem(`insert into radcore.employees (code, name, email, payslip_email) select $1, $2, $3, $3 from p returning id`, [`PE-${tag()}`, `Person ${tag()}`, email])).rows[0] as { id: string };
      slips.push(((await asSystem(`insert into radcore.payslips (month_id, employee_id, paid_halves, basic, hra, other_allowances, net)
        select $1, $2, 60, 1000, 0, 0, 1000 from p returning id`, [m.id, e.id])).rows[0] as { id: string }).id);
    }
    return { id: m.id, label, slips };
  }
  const runJob = async (input: { monthId: string; payslipId?: string }, mailer: Mailer) => payslipEmailJob({ mailer, publicOrigin: 'https://erp.example.test' })
    .handle({ input, by: 'system:payslip-email' }, randomUUID(), { open: (as, _job, work) => runInTransaction(db, WRITE, as, randomUUID(), work), load: async () => null, alert: async () => undefined });
  const fake = () => {
    const send = vi.fn<Mailer['send']>(async () => undefined);
    return { send, tokens: () => send.mock.calls.map(([m]) => m.text.split('#token=')[1]?.split('\n')[0] ?? '') };
  };
  const row = async (slip: string) => (await su.query<{ queued: boolean; sent: boolean; link: string | null }>(
    'select queued_at is not null queued, sent_at is not null sent, link_id link from radcore.payslip_emails where payslip_id = $1', [slip])).rows[0];

  it('queues one job when the last batch makes the month paid, with the month’s id and no token', async () => {
    const who = await admin();
    const m = await month('approved', ['a@example.in', 'b@example.in', 'c@example.in']);
    const today = ((await su.query<{ d: string }>('select current_date::text as d')).rows[0] as { d: string }).d;
    await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => openFinancialYear(ctx, today));
    const cash = ((await su.query(`select id from radcore.accounts where system_key = 'cash'`)).rows[0] as { id: string }).id;
    const queued = async () => (await su.query<{ data: unknown }>(`select data from radcore.jobs_outbox where name = $1 and data->>'monthId' = $2`, [PAYSLIP_EMAIL.name, m.id])).rows;
    await serve(who, async (call) => {
      const first = await call('POST', `/payroll/months/${m.id}/payments`, { id: m.id, accountId: cash, payslipIds: m.slips.slice(0, 2) });
      expect(first.status).toBe(200);
      expect(await queued()).toHaveLength(0);
      expect((await call('POST', `/payroll/months/${m.id}/payments`, { id: m.id, accountId: cash })).status).toBe(200);
    });
    const jobs = await queued();
    expect(jobs).toHaveLength(1);
    expect(JSON.stringify(jobs[0]?.data)).not.toMatch(/token|@example/);
    // The queued payload is accepted by the job's own strict schema.
    expect(PAYSLIP_EMAIL.input.parse(jobs[0]?.data)).toEqual({ monthId: m.id });
  });

  it('mails each person once with their own link and no figure, skips and names a missing address, and sends nothing twice on a retry', async () => {
    const m = await month('paid', ['a@example.in', null, 'c@example.in']);
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    await runJob({ monthId: m.id }, mail); // the job retried, or the month paid in a second batch's turn
    expect(mail.send.mock.calls.map(([x]) => x.to).toSorted()).toEqual(['a@example.in', 'c@example.in']);
    const text = mail.send.mock.calls[0]?.[0].text ?? '';
    expect(text).toMatch(/^Your payslip for 21\d\d-\d\d is ready/);
    expect(text).not.toMatch(/1000|net|pay:/i);
    // Each token opens exactly its own payslip, and the missing address has a row with nothing queued.
    const links = (await su.query<{ record_id: string; token_hash: string }>(`select record_id, token_hash from radcore.public_links where action = 'payroll.payslip' and record_id = any($1)`, [m.slips])).rows;
    expect(mail.tokens().map((t) => links.find((l) => l.token_hash === createHash('sha256').update(t).digest('hex'))?.record_id).toSorted()).toEqual([m.slips[0], m.slips[2]].toSorted());
    expect(await row(m.slips[1] ?? '')).toEqual({ queued: false, sent: false, link: null });
    const who = await admin();
    const states = await serve(who, async (call) => (await call('GET', `/payroll/months/${m.id}/payslip-emails`)).body.items?.map((i) => i['state']));
    expect(states).toEqual(expect.arrayContaining(['sent', 'no_address']));
    expect(states).toHaveLength(3);
    // The first token opens its payslip, until revoked.
    const open = (token: string) => serve(SYSTEM, async (call) => (await call('POST', '/l/payslip', { token })).status);
    expect(await open(mail.tokens()[0] ?? '')).toBe(200);
    await asSystem(`update radcore.public_links set revoked_at = now(), revoked_by = 'system:test' from p where record_id = any($1) and action = 'payroll.payslip'`, [m.slips]);
    expect(await open(mail.tokens()[0] ?? '')).toBe(404);
  });

  it('after a failed send, a retry spends the unsent link and mails each person once', async () => {
    const m = await month('paid', ['a@example.in', 'c@example.in']);
    const mail = fake();
    mail.send.mockRejectedValueOnce(new Error('mail down'));
    await expect(runJob({ monthId: m.id }, mail)).rejects.toThrow('were not sent');
    const unsent = (await su.query<{ link_id: string }>(`select link_id from radcore.payslip_emails where payslip_id = any($1) and failure is not null`, [m.slips])).rows[0]?.link_id;
    expect(unsent).toEqual(expect.any(String));
    await runJob({ monthId: m.id }, mail);
    expect(mail.send).toHaveBeenCalledTimes(3); // the failed try, then one each
    expect(new Set(mail.send.mock.calls.map(([x]) => x.to)).size).toBe(2);
    expect((await su.query('select revoked_at from radcore.public_links where id = $1', [unsent])).rows[0]).toMatchObject({ revoked_at: expect.any(Date) });
    await runJob({ monthId: m.id }, mail);
    expect(mail.send).toHaveBeenCalledTimes(3);
  });

  it('records nothing as sent without a mail account, and sends once one is set up; a job that gives up shows as failed', async () => {
    const who = await admin();
    const m = await month('paid', ['a@example.in', 'c@example.in']);
    const none = { ...fake(), live: false };
    await payslipEmailJob({ mailer: { send: none.send, live: false }, publicOrigin: 'https://erp.example.test' })
      .handle({ input: { monthId: m.id }, by: 'system:payslip-email' }, randomUUID(), { open: (as, _job, work) => runInTransaction(db, WRITE, as, randomUUID(), work), load: async () => null, alert: async () => undefined });
    expect(none.send).not.toHaveBeenCalled();
    const states = (path: string) => serve(who, async (call) => (await call('GET', path)).body.items?.map((i) => i['state']));
    expect(await states(`/payroll/months/${m.id}/payslip-emails`)).toEqual(['no_mail_account', 'no_mail_account']);
    expect(await row(m.slips[0] ?? '')).toMatchObject({ sent: false, link: null });
    // Set up later, the resend is not held back by the five minutes, and the month's job sends to both.
    await serve(who, async (call) => expect((await call('POST', `/payroll/payslips/${m.slips[0]}/email`, {})).status).toBe(200));
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    expect(mail.send).toHaveBeenCalledTimes(2);
    // A job that gave up leaves what was still to go as failed.
    const g = await month('paid', ['a@example.in']);
    const down = fake();
    down.send.mockRejectedValue(new Error('mail down'));
    await expect(runJob({ monthId: g.id }, down)).rejects.toThrow('were not sent');
    await payslipEmailJob({ mailer: down, publicOrigin: 'https://erp.example.test' }).handleDead?.({ input: { monthId: g.id }, by: 'system:payslip-email' }, randomUUID(),
      { open: (as: Principal, _job: string, work: Parameters<typeof runInTransaction>[4]) => runInTransaction(db, WRITE, as, randomUUID(), work) } as never);
    expect(await states(`/payroll/months/${g.id}/payslip-emails`)).toEqual(['failed']);
  });

  it('a send with no mail account leaves the link already mailed open', async () => {
    const m = await month('paid', ['a@example.in']);
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    const open = (token: string) => serve(SYSTEM, async (call) => (await call('POST', '/l/payslip', { token })).status);
    await asSystem(`update radcore.payslip_emails set queued_at = queued_at - interval '6 minutes', sent_at = sent_at - interval '6 minutes' from p where payslip_id = $1`, [m.slips[0]]);
    await serve(await admin(), async (call) => expect((await call('POST', `/payroll/payslips/${m.slips[0]}/email`, {})).status).toBe(200));
    await payslipEmailJob({ mailer: { send: mail.send, live: false }, publicOrigin: 'https://erp.example.test' })
      .handle({ input: { monthId: m.id }, by: 'system:payslip-email' }, randomUUID(), { open: (as, _job, work) => runInTransaction(db, WRITE, as, randomUUID(), work), load: async () => null, alert: async () => undefined });
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(await open(mail.tokens()[0] ?? '')).toBe(200);
    expect(await row(m.slips[0] ?? '')).toMatchObject({ link: expect.any(String) });
  });

  it('one failing address does not stop the others, and a retry mails only that one', async () => {
    const m = await month('paid', ['a@example.in', 'bad@example.in', 'c@example.in']);
    const mail = fake();
    mail.send.mockImplementation(async ({ to }) => { if (to === 'bad@example.in') throw new Error('mailbox refused'); });
    await expect(runJob({ monthId: m.id }, mail)).rejects.toThrow('were not sent');
    expect(mail.send).toHaveBeenCalledTimes(3);
    expect(JSON.stringify((await su.query('select failure from radcore.payslip_emails where payslip_id = any($1)', [m.slips])).rows)).not.toContain('refused');
    mail.send.mockImplementation(async () => undefined);
    await runJob({ monthId: m.id }, mail);
    expect(mail.send.mock.calls.map(([x]) => x.to).toSorted()).toEqual(['a@example.in', 'bad@example.in', 'bad@example.in', 'c@example.in']);
  });

  it('a resend revokes the link already mailed', async () => {
    const m = await month('paid', ['a@example.in']);
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    const [old] = mail.tokens();
    const open = (token: string) => serve(SYSTEM, async (call) => (await call('POST', '/l/payslip', { token })).status);
    expect(await open(old ?? '')).toBe(200);
    await asSystem(`update radcore.payslip_emails set queued_at = queued_at - interval '6 minutes', sent_at = sent_at - interval '6 minutes' from p where payslip_id = $1`, [m.slips[0]]);
    await serve(await admin(), async (call) => expect((await call('POST', `/payroll/payslips/${m.slips[0]}/email`, {})).status).toBe(200));
    await runJob({ monthId: m.id, payslipId: m.slips[0] as string }, mail);
    expect(await open(old ?? '')).toBe(404);
    expect(await open(mail.tokens()[1] ?? '')).toBe(200);
  });

  it('mails nothing for a month that is not paid (reopened, or a payment that did not stand)', async () => {
    const m = await month('approved', ['a@example.in']);
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    expect(mail.send).not.toHaveBeenCalled();
    expect(await row(m.slips[0] ?? '')).toBeUndefined();
  });

  it('resends one payslip on pay:read, refuses a second click, a month not paid and a missing address, and never mails the others again', async () => {
    const who = await admin();
    const m = await month('paid', ['a@example.in', null]);
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    const [a, b] = m.slips as [string, string];
    await serve(who, async (call) => {
      expect((await call('POST', `/payroll/payslips/${b}/email`, {})).body['code']).toBe('no_email');
      // HR adds the address on the employee's own page (PATCH), then the payslip goes.
      const emp = ((await asSystem(`select employee_id from radcore.payslips p2, p where p2.id = $1`, [b])).rows[0] as { employee_id: string }).employee_id;
      expect((await call('PATCH', `/hr/employees/${emp}`, { id: emp, email: 'b@example.in' })).status).toBe(200);
      // An address HR set is not trusted until pay:read confirms what was on screen.
      expect((await call('POST', `/payroll/payslips/${b}/email`, {})).body['code']).toBe('address_not_confirmed');
      expect((await call('POST', `/payroll/employees/${emp}/payslip-email/confirm`, { id: emp, address: 'other@example.in' })).body['code']).toBe('address_changed');
      const seen = await call('GET', `/payroll/employees/${emp}/payslip-address`);
      expect(seen.body['address']).toBe('b@example.in');
      expect((await call('POST', `/payroll/employees/${emp}/payslip-email/confirm`, { id: emp, address: String(seen.body['address']) })).status).toBe(200);
      expect((await call('POST', `/payroll/payslips/${b}/email`, {})).status).toBe(200);
      expect((await call('POST', `/payroll/payslips/${b}/email`, {})).body['code']).toBe('emailed_recently');
      expect((await call('POST', `/payroll/payslips/${randomUUID()}/email`, {})).status).toBe(404);
    });
    // Two clicks queue one job, and it mails the one person.
    await runJob({ monthId: m.id, payslipId: b }, mail);
    await runJob({ monthId: m.id, payslipId: b }, mail);
    expect(mail.send.mock.calls.map(([x]) => x.to)).toEqual(['a@example.in', 'b@example.in']);
    // A person already sent gets another only on their own resend, once its five minutes have passed.
    await asSystem(`update radcore.payslip_emails set queued_at = queued_at - interval '6 minutes', sent_at = sent_at - interval '6 minutes' from p where payslip_id = $1`, [a]);
    await serve(who, async (call) => expect((await call('POST', `/payroll/payslips/${a}/email`, {})).status).toBe(200));
    await runJob({ monthId: m.id, payslipId: a }, mail);
    expect(mail.send.mock.calls.map(([x]) => x.to)).toEqual(['a@example.in', 'b@example.in', 'a@example.in']);
    const open = await month('approved', ['x@example.in']);
    await serve(who, async (call) => expect((await call('POST', `/payroll/payslips/${open.slips[0]}/email`, {})).body['code']).toBe('wrong_status'));
    // Without pay:read the names and the button are refused.
    const accounts: Principal = { kind: 'user', userId: randomUUID(), permissions: ['payroll:pay', 'session:read'], ownScope: [] };
    await serve(accounts, async (call) => {
      expect((await call('GET', `/payroll/months/${m.id}/payslip-emails`)).status).toBe(403);
      expect((await call('POST', `/payroll/payslips/${a}/email`, {})).status).toBe(403);
      expect((await call('GET', `/payroll/months/${m.id}/payslip-email-counts`)).body).toEqual({ sent: 2, waiting: 0, noAddress: 0, notSent: 0 });
    });
  });

  it('mails an address HR changed only after pay:read confirms it, never lets HR confirm, and mails a sign-in employee at the sign-in address', async () => {
    const m = await month('paid', ['a@example.in', 'b@example.in']);
    const [a, b] = m.slips as [string, string];
    const empOf = async (slip: string) => ((await asSystem(`select employee_id from radcore.payslips p2, p where p2.id = $1`, [slip])).rows[0] as { employee_id: string }).employee_id;
    // HR changes a confirmed address: nothing is sent to it.
    await asSystem(`update radcore.employees set email = 'changed@example.in' from p where id = $1`, [await empOf(a)]);
    // A sign-in employee is mailed at the sign-in's address whatever employees.email says.
    const signIn = (await asSystem(`insert into radcore.users (email, display_name, status, password_hash, password_set_at, role)
      select $1, 'Signed in', 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), 'accounts' from p returning id`, [`signin.${tag().toLowerCase()}@example.in`])).rows[0] as { id: string };
    await asSystem(`update radcore.employees set user_id = $2, email = 'ignored@example.in', payslip_email = null from p where id = $1`, [await empOf(b), signIn.id]);
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    expect(mail.send.mock.calls.map(([x]) => x.to)).toEqual([expect.stringMatching(/^signin\./)]);
    const who = await admin();
    const hr = await admin('hr');
    const e = await empOf(a);
    await serve(hr, async (call) => expect((await call('POST', `/payroll/employees/${e}/payslip-email/confirm`, { id: e, address: 'changed@example.in' })).status).toBe(403));
    expect(await serve(who, async (call) => (await call('GET', `/payroll/months/${m.id}/payslip-emails`)).body.items?.map((i) => i['state']))).toEqual(expect.arrayContaining(['unconfirmed', 'sent']));
    expect(await serve(who, async (call) => (await call('GET', `/payroll/months/${m.id}/payslip-email-counts`)).body)).toEqual({ sent: 1, waiting: 0, noAddress: 1, notSent: 0 });
    await serve(who, async (call) => expect((await call('POST', `/payroll/employees/${e}/payslip-email/confirm`, { id: e, address: 'changed@example.in' })).status).toBe(200));
    // Confirming sends nothing: the row says so, and the counts agree with it.
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(await serve(who, async (call) => (await call('GET', `/payroll/months/${m.id}/payslip-emails`)).body.items?.map((i) => i['state']))).toEqual(expect.arrayContaining(['not_sent', 'sent']));
    expect(await serve(who, async (call) => (await call('GET', `/payroll/months/${m.id}/payslip-email-counts`)).body)).toEqual({ sent: 1, waiting: 0, noAddress: 0, notSent: 1 });
    await runJob({ monthId: m.id }, mail);
    expect(mail.send.mock.calls.map(([x]) => x.to)).toEqual([expect.stringMatching(/^signin\./), 'changed@example.in']);
  });

  it('keeps every token out of the logs, the audit trail, the access log and the job queue', async () => {
    const m = await month('paid', ['a@example.in', 'c@example.in']);
    const mail = fake();
    await runJob({ monthId: m.id }, mail);
    const tokens = mail.tokens();
    expect(tokens).toHaveLength(2);
    const seen = [logged.join('\n'), ...(await Promise.all(['radcore.audit_log', 'radcore.access_log', 'radcore.jobs_outbox', 'radcore.payslip_emails', 'radcore.public_links']
      .map(async (t) => JSON.stringify((await su.query(`select to_jsonb(x) j from ${t} x`)).rows))))].join('\n');
    for (const token of tokens) expect(seen).not.toContain(token);
  });
});
