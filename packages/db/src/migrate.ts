// The migration runner (RAD-25, ADR-004 §3, RC-052), forward-only with the owner login, before the apps start.
// drizzle's migrator runs all pending migrations in one transaction but takes no lock and reads the last applied one
// before it opens, so this takes a session advisory lock first, on the same client.
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

export const MIGRATIONS_FOLDER = join(import.meta.dirname, '..', 'migrations');
// Hashed by hashtextextended(key, 0); the partition top-up takes the same lock (ADR-005 §8).
export const MIGRATION_LOCK_KEY = 'radcore.migrate';
/** The future months each log keeps a partition for, after every deploy's top-up (ADR-005 §8). */
export const LOG_MONTHS_AHEAD = 12;

/** Applies the migrations, then tops up the log partitions under the same lock (ADR-005 §8). `topUp: false` is for a
 * test migrating a partial folder, which may stop before the partitions' function exists. */
export async function migrate(url: string, { migrationsFolder = MIGRATIONS_FOLDER, topUp = true } = {}): Promise<void> {
  const client = new pg.Client({
    connectionString: url,
    application_name: 'radcore-migrate',
    // A second runner fails after 5 s (CI serialises deploys, ADR-004 §3); a migration never queues long behind traffic.
    lock_timeout: 5_000,
    statement_timeout: 15 * 60_000,
  });
  await client.connect();
  try {
    // The principal of a migration's rows (ADR-005 §5), on the session: a URL's own `?options=` replaced the
    // connection's options, and it was lost (RAD-82).
    await client.query("select set_config('app.principal', 'system:migrate', false)");
    try {
      // ADR-002 L3's exceptions: this lock, and the partition top-up below.
      await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [MIGRATION_LOCK_KEY]);
    } catch (error) {
      // 55P03 lock_not_available: lock_timeout ran out.
      if ((error as { code?: string }).code === '55P03') {
        throw new Error('another migration is running: the radcore.migrate lock was still held after 5 s', { cause: error });
      }
      throw error;
    }
    await drizzleMigrate(drizzle({ client }), { migrationsFolder, migrationsSchema: 'drizzle', migrationsTable: '__drizzle_migrations' });
    // ADR-005 §8: idempotent, on every deploy and in the test setup.
    if (topUp) {
      await client.query('select radcore.add_log_partitions($1)', [LOG_MONTHS_AHEAD]);
    }
  } finally {
    await client.end();
  }
}
