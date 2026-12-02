// RAD-175 (ADR-004 §7): the test copy's database is a Supabase project, whose own services connect to it under their
// own roles: the pooler's auth query as pgbouncer, PostgREST as authenticator, Storage as supabase_storage_admin, and
// so on. Migration 0002 revokes CONNECT from PUBLIC, which production wants, and that locked them out: the pooler's
// auth query timed out (EAUTHQUERY), and PostgREST and Storage went unhealthy. So after migrating, the review-copy
// workflow gives CONNECT back to each of those roles that exists. 0002 itself stays as it is.
// Run with the admin URL (Supabase's postgres user), which ensureLogins let SET ROLE to radcore_owner, the
// database's owner: `REVIEW_DATABASE_ADMIN_URL=… node tools/supabase-connect.ts`. A GRANT already held changes
// nothing, so it is safe to run on every deploy.
import pg from 'pg';

/** Supabase's own service roles that connect to the project database. */
export const SUPABASE_ROLES = ['pgbouncer', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin', 'supabase_realtime_admin',
  'supabase_functions_admin', 'supabase_replication_admin', 'supabase_read_only_user', 'dashboard_user', 'supabase_etl_admin'] as const;

/** Grants CONNECT on the current database to each of `roles` that exists, as its owner; answers the ones granted. */
export async function grantServiceConnect(adminUrl: string, roles: readonly string[] = SUPABASE_ROLES): Promise<string[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ rolname: string }>('select rolname from pg_roles where rolname = any($1) order by rolname', [[...roles]]);
    if (rows.length === 0) return [];
    // The owner grants: radcore_owner owns the database since ensureLogins (RAD-24).
    await client.query('set role radcore_owner');
    const db = client.escapeIdentifier((await client.query<{ name: string }>('select current_database() as name')).rows[0]?.name ?? '');
    for (const { rolname } of rows) await client.query(`grant connect on database ${db} to ${client.escapeIdentifier(rolname)}`);
    return rows.map((r) => r.rolname);
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const adminUrl = process.env['ADMIN_URL'];
  if (!adminUrl) throw new Error('ADMIN_URL is not set');
  const granted = await grantServiceConnect(adminUrl);
  // Role names only: they are Supabase's public names, not secrets.
  console.log(granted.length === 0 ? 'no Supabase service roles here: nothing granted' : `CONNECT granted to ${granted.join(', ')}`);
}
