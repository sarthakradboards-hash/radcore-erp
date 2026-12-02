// RAD-175: after 0002 revokes CONNECT from PUBLIC, the test copy's workflow gives it back to Supabase's own roles that
// exist, as the owner login, and running it again changes nothing. In a database of its own, with a
// stand-in role of the test's own (roles belong to the whole server).
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grantServiceConnect } from './supabase-connect.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the Supabase grant test must run, not skip');
});

describe.skipIf(!adminUrl)('giving Supabase service roles CONNECT back', { timeout: 60_000 }, () => {
  const role = `t_service_${randomBytes(6).toString('hex')}`;
  const own: { db?: Awaited<ReturnType<typeof freshDatabase>>; su?: pg.Pool } = {};
  beforeAll(async () => {
    own.db = await freshDatabase(adminUrl ?? '');
    own.su = new pg.Pool({ connectionString: own.db.superUrl, max: 1 });
    await own.su.query(`create role ${role} nologin`);
  }, 120_000);
  afterAll(async () => {
    await own.su?.end();
    await own.db?.drop();
    const c = new pg.Client({ connectionString: adminUrl });
    await c.connect();
    await c.query(`drop role if exists ${role}`);
    await c.end();
  }, 120_000);
  const canConnect = async () => (await own.su?.query<{ ok: boolean }>(
    'select has_database_privilege($1, current_database(), \'CONNECT\') ok', [role]))?.rows[0]?.ok;

  it('grants only roles that exist, as the owner, and a second run changes nothing', async () => {
    expect(await canConnect()).toBe(false); // 0002 revoked it from PUBLIC
    const url = own.db?.ownerUrl ?? ''; // the owner login, as the workflow runs it
    expect(await grantServiceConnect(url, [role, 'no_such_role_here'])).toEqual([role]);
    expect(await canConnect()).toBe(true);
    expect(await grantServiceConnect(url, [role])).toEqual([role]);
    expect(await grantServiceConnect(url, ['no_such_role_here'])).toEqual([]);
    const { rows } = await own.su?.query<{ grantor: string }>(`select r.rolname grantor from pg_database d, aclexplode(d.datacl) a
      join pg_roles r on r.oid = a.grantor join pg_roles g on g.oid = a.grantee where d.datname = current_database() and g.rolname = $1`, [role])
      ?? { rows: [] };
    expect(rows.map((r) => r.grantor)).toEqual(['radcore_owner']);
  });
});
