// RAD-25 (M1-07, RC-052): the migration runner on a real PostgreSQL. It applies the migrations once, under an advisory
// lock, in one transaction, forward-only, from an empty database and as an upgrade. Each test makes its own empty
// database and drops it, so the shuffled order doesn't matter.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { getConstructionPlans } from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';
import { MIGRATION_LOCK_KEY, MIGRATIONS_FOLDER, migrate } from '../packages/db/src/migrate.ts';
import { dropDatabase } from './test-database.ts';

// The server's admin login: each test makes a database of its own.
const url = process.env['TEST_DATABASE_ADMIN_URL'];
// The commit CI compares the migrations with (.github/workflows/ci.yml).
const base = process.env['MIGRATIONS_BASE'];

type Journal = { entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[] };
const readJournal = (dir: string) => JSON.parse(readFileSync(join(dir, 'meta', '_journal.json'), 'utf8')) as Journal;
const MIGRATIONS = readJournal(MIGRATIONS_FOLDER).entries.length;

// pg-boss's construction plan without the transaction it wraps itself in; the migrator already runs one.
const pgbossBody = () => {
  const m = /^\s*BEGIN;\s*SET LOCAL lock_timeout = \d+;\s*SET LOCAL idle_in_transaction_session_timeout = \d+;\s*([\s\S]*?);\s*COMMIT;\s*$/
    .exec(getConstructionPlans('pgboss'));
  if (!m?.[1]) throw new Error("pg-boss's construction plan changed shape");
  return `${m[1]};\n`;
};

async function query<T extends pg.QueryResultRow>(dbUrl: string, text: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  try {
    return (await c.query<T>(text)).rows;
  } finally {
    await c.end();
  }
}
const applied = async (dbUrl: string) => (await query<{ n: number }>(dbUrl,
  'select count(*)::int as n from drizzle.__drizzle_migrations'))[0]?.n;
const hasSchema = async (dbUrl: string, name: string) =>
  (await query<{ ok: boolean }>(dbUrl, `select to_regnamespace('${name}') is not null as ok`))[0]?.ok;

// A fresh empty database for one test, dropped afterwards.
async function withDatabase(fn: (dbUrl: string) => Promise<void>) {
  const name = `radcore_mig_${randomBytes(8).toString('hex')}`;
  await query(url ?? '', `create database ${name}`);
  const dbUrl = new URL(url ?? '');
  dbUrl.pathname = `/${name}`;
  try {
    await fn(dbUrl.toString());
  } finally {
    await dropDatabase(url ?? '', name);
  }
}

// A copy of the migrations folder as an earlier release had it (`keep` entries), plus `extra` migrations after them.
async function withFolder(keep: number, extra: string[], fn: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'radcore-migrations-'));
  try {
    cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
    const journal = readJournal(dir);
    journal.entries = journal.entries.slice(0, keep);
    const last = journal.entries.at(-1)?.when ?? 0;
    extra.forEach((text, i) => {
      const tag = `${String(keep + i).padStart(4, '0')}_extra`;
      writeFileSync(join(dir, `${tag}.sql`), text);
      journal.entries.push({ idx: keep + i, version: '7', when: last + i + 1, tag, breakpoints: true });
    });
    writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the migration tests must run, not skip');
});

describe('the migration files', () => {
  // drizzle applies a migration only if its `when` is later than the last one applied, so one merged from a parallel
  // branch with an earlier `when` would be skipped on every database already migrated, while CI's fresh one applies it.
  it('are in journal order, each `when` later than the one before (regenerate yours after merging dev)', () => {
    const entries = readJournal(MIGRATIONS_FOLDER).entries;
    expect(entries.map((e) => e.idx)).toEqual(entries.map((_, i) => i));
    expect(entries.filter((e, i) => i > 0 && e.when <= (entries[i - 1]?.when ?? 0)).map((e) => e.tag)).toEqual([]);
  });

  // Against the base commit (a PR's base, or the commit before a push): a branch whose migration is older than one
  // that merged meanwhile fails here before the journal merge would hide it, and merged migrations never change.
  it.runIf(process.env['CI'] && !base)('has the base commit in CI', () => {
    expect.fail('MIGRATIONS_BASE is not set: in CI the migrations are compared with the base commit');
  });

  it.skipIf(!base)('dates each new migration after the newest one at the base, and leaves merged ones unchanged', () => {
    const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' });
    expect(git('rev-parse', '--verify', `${base}^{commit}`).status).toBe(0);
    const shown = git('show', `${base}:packages/db/migrations/meta/_journal.json`);
    // Before the first migration merged, the base has no journal.
    const merged = shown.status === 0 ? (JSON.parse(shown.stdout) as Journal).entries : [];
    const entries = readJournal(MIGRATIONS_FOLDER).entries;
    const newest = Math.max(0, ...merged.map((e) => e.when));
    expect(entries.filter((e) => !merged.some((m) => m.tag === e.tag) && e.when <= newest).map((e) => e.tag)).toEqual([]);
    expect(merged.filter((m) => !entries.some((e) => e.tag === m.tag && e.when === m.when)).map((m) => m.tag)).toEqual([]);
    const lf = (s: string) => s.replaceAll('\r\n', '\n');
    expect(merged.filter((m) => lf(git('show', `${base}:packages/db/migrations/${m.tag}.sql`).stdout)
      !== lf(readFileSync(join(MIGRATIONS_FOLDER, `${m.tag}.sql`), 'utf8'))).map((m) => m.tag)).toEqual([]);
  });

  // ADR-002: L3 is off in migrate.ts for the advisory lock and the partition top-up under it (ADR-005 §8) only.
  it('migrate.ts makes exactly three raw calls: the principal, the lock and the partition top-up', () => {
    const source = readFileSync(join(MIGRATIONS_FOLDER, '..', 'src', 'migrate.ts'), 'utf8');
    // \b, not \(, so a generic call such as client.query<Row>( counts too.
    expect(source.match(/\.(query|execute|unsafe)\b/g)).toEqual(['.query', '.query', '.query']);
    expect(source.match(/query\("[^"]*"\)|query\('[^']*'/g)).toEqual([
      "query(\"select set_config('app.principal', 'system:migrate', false)\")",
      "query('select pg_advisory_lock(hashtextextended($1, 0))'", "query('select radcore.add_log_partitions($1)'"]);
  });

  it("creates pg-boss's schema from pg-boss's own construction plan (ADR-002 §4)", () => {
    // A Windows checkout may have CRLF line ends.
    const file = readFileSync(join(MIGRATIONS_FOLDER, '0001_pgboss.sql'), 'utf8').replaceAll('\r\n', '\n');
    // shortcut: pins 0001 to pg-boss 12.38.0's plan; upgrading pg-boss adds a migration from getMigrationPlans instead.
    expect(file.split('\n').filter((l) => !l.startsWith('-- ')).join('\n')).toBe(pgbossBody());
  });
});

// Each test migrates a whole empty database (eleven migrations, the audit engine's among them), alongside the rest of
// the suite: 5 s isn't enough under that load.
describe.skipIf(!url)('the migration runner', { timeout: 30_000 }, () => {
  it('migrates an empty database, and a second run finds nothing to do', async () => {
    await withDatabase(async (db) => {
      await migrate(db);
      expect(await applied(db)).toBe(MIGRATIONS);
      expect(await hasSchema(db, 'radcore')).toBe(true);
      const version = /INSERT INTO pgboss\.version\(version\) VALUES \('(\d+)'\)/.exec(pgbossBody())?.[1];
      expect((await query<{ version: number }>(db, 'select version from pgboss.version'))).toEqual([{ version: Number(version) }]);
      await migrate(db);
      expect(await applied(db)).toBe(MIGRATIONS);
    });
  });

  it('upgrades a database an earlier release migrated', async () => {
    await withDatabase(async (db) => {
      await withFolder(1, [], (dir) => migrate(db, { migrationsFolder: dir, topUp: false }));
      expect(await applied(db)).toBe(1);
      expect(await hasSchema(db, 'pgboss')).toBe(false);
      await migrate(db);
      expect(await applied(db)).toBe(MIGRATIONS);
      expect(await hasSchema(db, 'pgboss')).toBe(true);
    });
  });

  // RAD-35 (the auditor and the coordinator on #130): 0024_roles makes users.role NOT NULL as an upgrade (ADR-004). A
  // database that already has its first admin, such as a developer's after the bootstrap, takes it with them made admin;
  // one with anyone else still without a role stops, saying so, rather than inventing one.
  describe('0024_roles on a database that already has people', () => {
    const FIRST = '00000000-0000-4000-8000-000000000001';
    const upTo = readJournal(MIGRATIONS_FOLDER).entries.findIndex((e) => e.tag.endsWith('_roles'));
    // A database migrated as the release before 0024 had it, holding its first admin and `others` more people.
    const before = async (db: string, others: number) => {
      expect(upTo).toBeGreaterThan(0);
      await withFolder(upTo, [], (dir) => migrate(db, { migrationsFolder: dir, topUp: false }));
      const more = Array.from({ length: others }, (_, i) => `, ('00000000-0000-4000-8000-00000000010${String(i)}', 'p${String(i)}@example.in', 'Person')`);
      await query(db, `begin;
        set local app.principal = 'system:test';
        insert into radcore.users (id, email, display_name) values ('${FIRST}', 'first.admin@example.in', 'First admin')${more.join('')};
        insert into radcore.bootstrap (key, user_id) values ('first_admin', '${FIRST}');
        commit`);
    };

    it('makes the first admin an admin, then the role required', async () => {
      await withDatabase(async (db) => {
        await before(db, 0);
        await migrate(db);
        expect(await query(db, 'select email, role, role_since is not null as since from radcore.users'))
          .toEqual([{ email: 'first.admin@example.in', role: 'admin', since: true }]);
        expect(await query(db, "select is_nullable from information_schema.columns where table_schema = 'radcore' and table_name = 'users' and column_name = 'role'"))
          .toEqual([{ is_nullable: 'NO' }]);
      });
    });

    it('stops, naming how many, when anyone else has no role, and applies none of it', async () => {
      await withDatabase(async (db) => {
        await before(db, 2);
        // drizzle wraps the database's error; its cause is the migration's own message.
        await expect(migrate(db)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/^2 people have no role/) } });
        expect(await applied(db)).toBe(upTo);
        expect(await query(db, "select count(*)::int as n from information_schema.columns where table_schema = 'radcore' and table_name = 'users' and column_name = 'role'"))
          .toEqual([{ n: 0 }]);
      });
    });
  });

  it('is forward-only: an earlier release on a newer database changes nothing', async () => {
    await withDatabase(async (db) => {
      await migrate(db);
      await withFolder(1, [], (dir) => migrate(db, { migrationsFolder: dir, topUp: false }));
      expect(await applied(db)).toBe(MIGRATIONS);
    });
  });

  it("stamps a seeding migration's rows as system:migrate, even when the URL brings its own options (RAD-82)", async () => {
    await withDatabase(async (db) => {
      // Its own `options`, as the test setup's owner URL has (`-c role=…`): they used to replace the principal's.
      const withOptions = new URL(db);
      withOptions.searchParams.set('options', '-c lock_timeout=6000');
      const seed = "insert into radcore.settings (key, value) values ('platform.migrate_probe', '1'::jsonb);";
      await withFolder(MIGRATIONS, [seed], (dir) => migrate(withOptions.toString(), { migrationsFolder: dir }));
      expect(await query(db, "select created_by, updated_by from radcore.settings where key = 'platform.migrate_probe'"))
        .toEqual([{ created_by: 'system:migrate', updated_by: 'system:migrate' }]);
    });
  });

  it('applies nothing when one pending migration fails', async () => {
    await withDatabase(async (db) => {
      await withFolder(MIGRATIONS, ['create table public.probe (x int);', 'select from no_such_table;'], async (dir) => {
        await expect(migrate(db, { migrationsFolder: dir, topUp: false })).rejects.toThrow(/no_such_table/);
      });
      expect(await applied(db)).toBe(0);
      expect(await hasSchema(db, 'radcore')).toBe(false);
      expect(await query(db, "select to_regclass('public.probe') as t")).toEqual([{ t: null }]);
    });
  });

  it('waits for the advisory lock, so two runners never apply the same migration', async () => {
    await withDatabase(async (db) => {
      const holder = new pg.Client({ connectionString: db });
      await holder.connect();
      try {
        await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [MIGRATION_LOCK_KEY]);
        const run = migrate(db);
        await vi.waitFor(async () => expect(await query(db,
          "select 1 from pg_stat_activity where application_name = 'radcore-migrate' and wait_event_type = 'Lock'")).toHaveLength(1));
        expect(await hasSchema(db, 'radcore')).toBe(false);
        await holder.query('select pg_advisory_unlock(hashtextextended($1, 0))', [MIGRATION_LOCK_KEY]);
        await run;
      } finally {
        await holder.end();
      }
      expect(await applied(db)).toBe(MIGRATIONS);
    });
  });

  // The architect's condition on RAD-25: a second runner waits at most lock_timeout (5 s), then says why it failed.
  it('fails after 5 s, saying another migration is running, while the lock stays held', async () => {
    await withDatabase(async (db) => {
      const holder = new pg.Client({ connectionString: db });
      await holder.connect();
      try {
        await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [MIGRATION_LOCK_KEY]);
        // The error maps 55P03 (lock_timeout ran out); the probe test below pins lock_timeout at 5s.
        await expect(migrate(db)).rejects.toThrow(/another migration is running/);
      } finally {
        await holder.end();
      }
      expect(await hasSchema(db, 'drizzle')).toBe(false);
    });
  }, 20_000);

  it('runs once when two runners start together', async () => {
    await withDatabase(async (db) => {
      // The second waits up to 5 s, so once the migrations take longer it fails, and says why.
      const runs = await Promise.allSettled([migrate(db), migrate(db)]);
      expect(runs.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
      expect(runs.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []))
        .filter((reason) => !/another migration is running/.test(reason))).toEqual([]);
      expect(await applied(db)).toBe(MIGRATIONS);
    });
  });

  it('writes as system:migrate, under a 5s lock timeout (ADR-004 §3, ADR-005 §5)', async () => {
    await withDatabase(async (db) => {
      await withFolder(MIGRATIONS, ["create table public.probe as select current_setting('app.principal') as principal,"
        + " current_setting('lock_timeout') as lock_timeout, current_setting('statement_timeout') as statement_timeout;"],
      (dir) => migrate(db, { migrationsFolder: dir, topUp: false }));
      expect(await query(db, 'select * from public.probe'))
        .toEqual([{ principal: 'system:migrate', lock_timeout: '5s', statement_timeout: '15min' }]);
    });
  });
});
