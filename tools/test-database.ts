// Vitest global setup: one fresh PostgreSQL database per test run, never one per test file (RC-005).
// With TEST_DATABASE_ADMIN_URL set (CI's PostgreSQL 16 service, or `npm run db:up` locally), it creates
// radcore_test_<random>, makes the three logins and gives the owner the database (RAD-24), runs the migrations into it
// as the owner (`npm run db:migrate`, RAD-25), and drops it when the run ends. Without it, database tests skip.
// Each login is the admin session narrowed with `-c role=`, so no password is needed:
// - TEST_DATABASE_URL: the runtime login radcore_app, what the api and worker run as;
// - TEST_DATABASE_OWNER_URL: the owner, for a test that makes its own tables or views;
// - TEST_DATABASE_SUPERUSER_URL: the admin itself, for a test that switches between the logins.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { ensureLogins } from './db-logins.ts';

const admin = (url: string) => new pg.Client({ connectionString: url });

/**
 * Drops a test database. `pool.end()` resolves when the client side is closed, while the server's backends may still be
 * going; `drop … with (force)` then terminates one mid-close and its client, with no error listener left, raises an unhandled
 * 57P01 (RAD-49). So wait briefly until none is connected, then force as before, so a leaked connection still can't hang a run.
 */
export async function dropDatabase(adminUrl: string, name: string, waitMs = 5000): Promise<void> {
  const c = admin(adminUrl);
  await c.connect();
  try {
    for (let t = Date.now(); Date.now() - t < waitMs; await new Promise((r) => setTimeout(r, 20))) {
      const { rows } = await c.query<{ n: number }>('select count(*)::int as n from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()', [name]);
      if (rows[0]?.n === 0) break;
    }
    await c.query(`drop database if exists ${name} with (force)`);
  } finally {
    await c.end();
  }
}

/** A fresh database, its logins and its migrations, and how to drop it: the run's own, or one for a test whose
 * processes must not share the run's (a real worker's outbox relay takes every due row in its database, RAD-79). */
export async function freshDatabase(adminUrl: string): Promise<{ appUrl: string; ownerUrl: string; superUrl: string; drop(): Promise<void> }> {
  // The name is ours, from random hex, so it can be written into the statement; identifiers can't be bound.
  const name = `radcore_test_${randomBytes(16).toString('hex')}`;
  const client = admin(adminUrl);
  await client.connect();
  await client.query(`create database ${name}`);
  await client.end();

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const as = (login: string) => {
    const u = new URL(url);
    u.searchParams.set('options', `-c role=${login}`);
    return u.toString();
  };
  await ensureLogins(url.toString());
  const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
  if (scripts['db:migrate']) {
    const r = spawnSync('npm run db:migrate', { stdio: 'inherit', shell: true, env: { ...process.env, MIGRATION_DATABASE_URL: as('radcore_owner') } });
    if (r.status !== 0) throw new Error('db:migrate failed on the fresh test database');
  }
  return {
    appUrl: as('radcore_app'), ownerUrl: as('radcore_owner'), superUrl: url.toString(),
    drop: () => dropDatabase(adminUrl, name),
  };
}

/** The run's one company profile, committed (the architect on RAD-112): in Maharashtra (27), as the tests' parties
 * mostly are. company.test.ts proves the unset profile by deleting it in a transaction that rolls back. */
async function seedCompany(superUrl: string): Promise<void> {
  const c = admin(superUrl);
  await c.connect();
  try {
    await c.query('begin');
    await c.query("set local app.principal = 'system:test'");
    await c.query(`insert into radcore.company (legal_name, gstin, address_line1, city, pincode)
      values ('Radboards Pvt Ltd', '27AAPFU0939F1ZV', 'Plot 4, Bhosari MIDC', 'Pune', '411019')`);
    await c.query('commit');
  } finally {
    await c.end();
  }
}

/** An approver made in the same millisecond as the request counts as made after it (approvals.ts compares
 * milliseconds), which a test can hit by chance. So in the run's database a user is stamped 1 ms early, after
 * stamp_who_when (triggers fire by name). */
async function usersMadeEarlier(superUrl: string): Promise<void> {
  const c = admin(superUrl);
  await c.connect();
  try {
    await c.query(`create schema test_only;
      create function test_only.older_user() returns trigger language plpgsql
        as $$ begin new.created_at := new.created_at - interval '1 millisecond'; return new; end $$;
      create trigger test_older_user before insert on radcore.users for each row execute function test_only.older_user()`);
  } finally {
    await c.end();
  }
}

export default async function setup() {
  const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
  if (!adminUrl) return undefined;
  const db = await freshDatabase(adminUrl);
  await seedCompany(db.superUrl);
  await usersMadeEarlier(db.superUrl);
  // Workers start after global setup, so they inherit these.
  process.env['TEST_DATABASE_URL'] = db.appUrl;
  process.env['TEST_DATABASE_OWNER_URL'] = db.ownerUrl;
  process.env['TEST_DATABASE_SUPERUSER_URL'] = db.superUrl;
  return db.drop;
}
