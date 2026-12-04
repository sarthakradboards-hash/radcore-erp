// RAD-175 (ADR-004 §7): the test copy's database is a Supabase project. Supabase's own roles connect to it: its
// `postgres` user (the SQL editor and dashboard), the pooler's auth query as pgbouncer, PostgREST as authenticator,
// Storage as supabase_storage_admin, and so on. Migration 0002 revokes CONNECT from PUBLIC, which production wants,
// and once ensureLogins made radcore_owner the owner, that locked them all out: the SQL editor can't connect, the
// pooler's auth query timed out (EAUTHQUERY), and PostgREST and Storage went unhealthy. So right after migrating,
// the review-copy workflow gives CONNECT back to each of those roles that exists. 0002 itself stays as it is.
// Run as the owner, the only login that can still connect and grant: `OWNER_URL=… node tools/supabase-connect.ts`.
// A GRANT already held changes nothing, so it is safe on every run.
import pg from 'pg';

/** Supabase's own roles that connect to the project database. */
export const SUPABASE_ROLES = ['postgres', 'pgbouncer', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin',
  'supabase_realtime_admin', 'supabase_functions_admin', 'supabase_replication_admin', 'supabase_read_only_user', 'dashboard_user',
  'supabase_etl_admin'] as const;

/** Grants CONNECT on the current database to each of `roles` that exists, as the owner login; answers the ones granted. */
export async function grantServiceConnect(ownerUrl: string, roles: readonly string[] = SUPABASE_ROLES): Promise<string[]> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ rolname: string }>('select rolname from pg_roles where rolname = any($1) order by rolname', [[...roles]]);
    const db = client.escapeIdentifier((await client.query<{ name: string }>('select current_database() as name')).rows[0]?.name ?? '');
    for (const { rolname } of rows) await client.query(`grant connect on database ${db} to ${client.escapeIdentifier(rolname)}`);
    return rows.map((r) => r.rolname);
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const ownerUrl = process.env['OWNER_URL'];
  if (!ownerUrl) throw new Error('OWNER_URL is not set');
  const granted = await grantServiceConnect(ownerUrl);
  // Role names only: they are Supabase's public names, not secrets.
  console.log(granted.length === 0 ? 'no Supabase roles here: nothing granted' : `CONNECT granted to ${granted.join(', ')}`);
}
