// RAD-92 (M2-14, ADR-005 §3 to §5 and §7c, RAD-40) on a real PostgreSQL, as the runtime login: the employee master over
// real HTTP. A code is unique whatever its case or spacing; a phone is kept in E.164 and an email in lower case; the
// phone and email reach a screen masked without pii:read, and each record shown unmasked is logged as a look; the audit
// redacts both; an employee is switched off, never deleted; and the new keys are ordinary ones an owner can grant
// (Sarthak, 15 Nov). Each test makes codes of its own, so the shuffled order doesn't matter.
import { randomBytes, randomUUID } from 'node:crypto';
import { platformTx, roleGrants } from '@radcore/db/platform';
import { addPerson, suggestCode, updatePerson } from '@radcore/lib-hr';
import { AppError, loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import hr from '../apps/api/src/routes/hr.ts';
import { principalFor } from '../packages/lib-platform/src/auth/principal.ts';
import { permissionMatrix, setRoleGrants } from '../packages/lib-platform/src/auth/roles-admin.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const config = () => loadConfig(testSettings({ DATABASE_URL: `postgres://radcore:${testPassword()}@127.0.0.1:1/radcore` }), 'api');
const ORIGIN = config().publicOrigin;
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SYSTEM: Principal = { kind: 'system', name: 'test', permissions: [] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const HR_PERSON = '00000000-0000-4000-8000-000000000093';
const hrStaff = (pii: boolean): Principal => ({ kind: 'user', userId: HR_PERSON,
  permissions: ['employees:read', 'employees:write', ...(pii ? ['pii:read'] : [])] });
class Rollback extends Error {}

describe.skipIf(!url || !superUrl)('the employee master', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });

  // A server with hr's routes, signed in as `principal`.
  // The handler shows personal data only to a same-origin (or typed-in) request (ADR-001 §7a), so serve() sends the
  // Sec-Fetch-Site a browser on the app's own page sends, unless a test says otherwise.
  async function serve<T>(principal: Principal, fn: (call: (method: string, path: string, body?: object) =>
    Promise<{ status: number; body: Record<string, unknown> }>) => Promise<T>, site = 'same-origin'): Promise<T> {
    const app = createApp(config(), { info: () => undefined, error: () => undefined }, { db, authenticate: async () => principal,
      routes: hr });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      return await fn(async (method, path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, ...(body === undefined ? {} : {
          body: JSON.stringify(body) }), headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': site,
          ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      });
    } finally {
      await server.stop();
    }
  }
  // A GET's input is one JSON `input` parameter (the handler's readInput).
  // A write as the superuser, in a transaction with a principal, as the who-and-when trigger requires (ADR-005 §5).
  async function asSuper<T extends pg.QueryResultRow>(text: string, values: unknown[]): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } finally {
      c.release();
    }
  }
  const list = (search: string, status?: 'active' | 'inactive') => `/hr/employees?input=${encodeURIComponent(JSON.stringify(
    { filter: { search, ...(status === undefined ? {} : { status }) }, limit: 10 }))}`;

  it('adds an employee, keeps the phone in E.164 and the email in lower case, and refuses the same code again', async () => {
    const code = `E-${tag()}`;
    await serve(hrStaff(true), async (call) => {
      const added = await call('POST', '/hr/employees', { code, name: 'Asha Rao', phone: '098765 43210',
        email: 'Asha.Rao@Example.IN', designation: 'Stores keeper', joinedOn: '2026-04-01' });
      expect(added.status).toBe(200);
      const again = await call('POST', '/hr/employees', { code: ` ${code.toLowerCase()} `, name: 'Another' });
      expect([again.status, again.body['code']]).toEqual([422, 'code_taken']);
      const { body } = await call('GET', list(code));
      expect(body['items']).toEqual([{ id: added.body['id'], code, name: 'Asha Rao', phone: '+919876543210',
        email: 'asha.rao@example.in', designation: 'Stores keeper', joinedOn: '2026-04-01', active: true }]);
    });
  });

  // Forty numbered codes under a letters-only prefix outnumber every other test's, and are rolled back.
  it('offers the next code of the most used shape, counting those who left', async () => {
    const prefix = `${[...randomBytes(8)].map((b) => String.fromCharCode(65 + (b % 26))).join('')}-`;
    let offered: string | null = null;
    await runInTransaction(db, WRITE, hrStaff(true), randomUUID(), async (ctx: Ctx) => {
      let last = '';
      for (let n = 1; n <= 40; n++) last = (await addPerson(ctx, { code: `${prefix}${String(n).padStart(3, '0')}`, name: 'Numbered' })).id;
      await updatePerson(ctx, { id: last, active: false });
      offered = (await suggestCode(ctx)).code;
      throw new Rollback();
    }).catch((e: unknown) => { if (!(e instanceof Rollback)) throw e; });
    expect(offered).toBe(`${prefix}041`);
    await serve(hrStaff(false), async (call) => {
      expect((await call('GET', `/hr/employee-code?input=${encodeURIComponent('{}')}`)).status).toBe(200);
    });
  });

  // RAD-40: masked without pii:read, a look logged per record shown unmasked.
  it('masks the phone to its last 4 and the email whole without pii:read, and logs a look only when shown', async () => {
    const code = `M-${tag()}`;
    const id = await serve(hrStaff(true), async (call) => (await call('POST', '/hr/employees',
      { code, name: 'Ravi Kumar', phone: '+91 91234 56789', email: 'ravi@example.in' })).body['id'] as string);
    const masked = await serve(hrStaff(false), async (call) => (await call('GET', list(code))).body['items']);
    expect(masked).toEqual([expect.objectContaining({ phone: { masked: '••••••6789' }, email: { masked: '••••••' } })]);
    const looks = async () => Number((await su.query("select count(*) from radcore.access_log where record_table = 'employees' and record_id = $1",
      [id])).rows[0]?.count);
    expect(await looks()).toBe(0);
    // A cross-site request is answered as if its sender held none of the keys: masked even with pii:read, and no look.
    const crossSite = await serve(hrStaff(true), async (call) => (await call('GET', list(code))).body['items'], 'cross-site');
    expect(crossSite).toEqual([expect.objectContaining({ phone: { masked: '••••••6789' }, email: { masked: '••••••' } })]);
    expect(await looks()).toBe(0);
    await serve(hrStaff(true), async (call) => call('GET', list(code)));
    expect(await looks()).toBe(1);
  });

  it('changes and clears details, switches an employee off, redacts contact details in the audit, and never deletes', async () => {
    const code = `U-${tag()}`;
    await serve(hrStaff(true), async (call) => {
      const id = (await call('POST', '/hr/employees', { code, name: 'Neha', phone: '9876500000', email: 'neha@example.in' })).body['id'];
      expect((await call('PATCH', `/hr/employees/${String(id)}`, { id, name: 'Neha S', email: null, active: false })).status).toBe(200);
      const { body } = await call('GET', list(code, 'inactive'));
      expect(body['items']).toEqual([expect.objectContaining({ name: 'Neha S', phone: '+919876500000', email: null, active: false })]);
      const missing = await call('PATCH', '/hr/employees/00000000-0000-4000-8000-0000000000ff', { id: '00000000-0000-4000-8000-0000000000ff', name: 'x' });
      expect(missing.status).toBe(404);
      const { rows } = await su.query<{ changed: string }>(
        "select changed::text from radcore.audit_log where table_name = 'employees' and record_id = $1 order by seq", [id]);
      expect(rows.map((r) => r.changed).join('\n')).not.toMatch(/9876500000|neha@example/);
      await expect(pool.query('delete from radcore.employees where id = $1', [id])).rejects.toMatchObject({ code: '42501' });
    });
  });

  // RAD-212 (ADR-014 §2): an applicant moved through stages and hired; the employee carries their contact; their profile is
  // masked without pii:read; a sign-in is given once, through the user invite.
  it('hires an applicant into an employee, shows the profile masked without pii:read, and gives one sign-in', async () => {
    const code = `H-${tag()}`;
    const [admin] = await asSuper<{ id: string }>(`insert into radcore.users (email, display_name, status, password_hash,
      password_set_at, role) values ($1, 'Admin', 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), 'admin') returning id`,
    [`admin.${tag().toLowerCase()}@example.in`]);
    const boss = (await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, admin?.id ?? ''))) ?? SYSTEM;
    const id = await serve(boss, async (call) => {
      const opening = (await call('POST', '/hr/openings', { title: 'Mechanic' })).body['id'] as string;
      const person = (await call('POST', '/hr/applicants', { openingId: opening, name: 'Kiran Das', phone: '9876512345', email: 'Kiran@Example.IN' })).body['id'] as string;
      expect((await call('PUT', `/hr/applicants/${person}/stage`, { id: person, stage: 'offer' })).status).toBe(200);
      const manager = (await call('POST', '/hr/employees', { code: `${code}-M`, name: 'Manager' })).body['id'] as string;
      const hired = await call('POST', `/hr/applicants/${person}/hire`, { id: person, code, joinedOn: '2026-12-01', designation: 'Mechanic',
        department: 'Workshop', managerId: manager, workState: '27' });
      expect(hired.status).toBe(200);
      const again = await call('POST', `/hr/applicants/${person}/hire`, { id: person, code: `${code}-2`, joinedOn: '2026-12-01', designation: 'x', workState: '27' });
      expect([again.status, again.body['code']]).toEqual([422, 'wrong_stage']);
      expect((await call('PUT', `/hr/applicants/${person}/stage`, { id: person, stage: 'applied' })).body['code']).toBe('wrong_stage');
      const listed = await call('GET', `/hr/applicants?input=${encodeURIComponent(JSON.stringify({ openingId: opening }))}`);
      expect(listed.body['applicants']).toEqual([expect.objectContaining({ stage: 'hired', employeeId: hired.body['id'] })]);
      expect((await call('PATCH', `/hr/openings/${opening}`, { id: opening, open: false })).status).toBe(200);
      expect((await call('POST', '/hr/applicants', { openingId: opening, name: 'Late' })).body['code']).toBe('opening_closed');
      const employee = hired.body['id'] as string;
      const signIn = { id: employee, email: `kiran.${tag().toLowerCase()}@example.in`, role: 'technician' };
      expect((await call('POST', `/hr/employees/${employee}/sign-in`, signIn)).status).toBe(200);
      expect((await call('POST', `/hr/employees/${employee}/sign-in`, signIn)).body['code']).toBe('has_sign_in');
      const own = (await call('POST', '/hr/employees', { code: `${code}-O`, name: 'Admin' })).body['id'] as string;
      await asSuper('update radcore.employees set user_id = $1 where id = $2', [admin?.id, own]);
      expect((await call('POST', `/hr/employees/${own}/sign-in`, { ...signIn, id: own })).body['code']).toBe('own_account');
      return employee;
    });
    const profile = (pii: boolean) => serve(hrStaff(pii), async (call) => (await call('GET', `/hr/employees/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`)).body);
    expect(await profile(true)).toMatchObject({ code, name: 'Kiran Das', phone: '+919876512345', email: 'kiran@example.in', designation: 'Mechanic',
      department: 'Workshop', workState: '27', manager: { name: 'Manager' }, signIn: true });
    expect(await profile(false)).toMatchObject({ phone: { masked: '••••••2345' }, email: { masked: '••••••' } });
  });

  // The built-in roles only: another file's test copies roles, and its copies hold these keys too (auditor-2).
  it('grants the starting keys from the plan, and none of them is held back to named roles', async () => {
    const { rows } = await su.query<{ grant: string }>(`select permission || ' ' || role as grant from radcore.role_grants
      where permission in ('employees:read', 'employees:write', 'cost:read')
        and role in (select role from radcore.role_templates) order by permission, role`);
    expect(rows.map((r) => r.grant)).toEqual([
      ...['accounts', 'admin', 'owner', 'stores'].map((r) => `cost:read ${r}`),
      ...['admin', 'hr', 'owner'].map((r) => `employees:read ${r}`),
      ...['admin', 'hr'].map((r) => `employees:write ${r}`)]);
  });

  // Sarthak, 15 Nov: the new keys stay dynamic, so an owner gives the service manager cost:read on the role screen. Done
  // inside a transaction that's rolled back, so the shared database's grants stay as shipped for the other files.
  it('lets an owner grant cost:read to the service manager role', async () => {
    const [user] = await asSuper<{ id: string }>(`insert into radcore.users (email, display_name, status, password_hash,
      password_set_at, role) values ($1, 'Owner', 'active', '$argon2id$v=19$m=19456,t=2,p=1$x$y', now(), 'owner') returning id`,
    [`owner.${tag().toLowerCase()}@example.in`]);
    const owner = (await runInTransaction(db, WRITE, SYSTEM, randomUUID(), (ctx) => principalFor(ctx, user?.id ?? ''))) ?? SYSTEM;
    const seen = { grants: [] as string[] };
    const grant = () => runInTransaction(db, WRITE, owner, randomUUID(), async (ctx: Ctx) => {
      const { version } = await permissionMatrix(ctx);
      const held = (await platformTx(ctx).select({ p: roleGrants.permission }).from(roleGrants)
        .where(eq(roleGrants.role, 'service_head'))).map((g) => g.p);
      await setRoleGrants(ctx, { key: 'service_head', grants: [...held, 'cost:read'].toSorted(), version,
        reason: 'The service manager prices parts' });
      seen.grants = (await platformTx(ctx).select({ p: roleGrants.permission }).from(roleGrants)
        .where(eq(roleGrants.role, 'service_head'))).map((g) => g.p);
      throw new Rollback();
    }).catch((e: unknown) => e);
    // Another file may change the matrix between the read and the write (as in roles-admin.test.ts, #160): the version
    // check refuses that, so read it again and retry on matrix_changed.
    let done = await grant();
    for (let i = 0; i < 5 && done instanceof AppError && done.code === 'matrix_changed'; i++) done = await grant();
    expect(done).toBeInstanceOf(Rollback);
    expect(seen.grants).toContain('cost:read');
    const after = await su.query("select 1 from radcore.role_grants where role = 'service_head' and permission = 'cost:read'");
    expect(after.rowCount).toBe(0);
  });
});
