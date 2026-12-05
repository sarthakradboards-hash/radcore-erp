// The database pool, the job queue and the health ping (ADR-002 L4's one place for the driver and pg-boss).
import { createHmac } from 'node:crypto';
import { SCHEMA, TIMEOUT_DEFAULTS, type Database as Drizzle } from '@radcore/db/schema';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { RateLimiterPostgres, RateLimiterRes } from 'rate-limiter-flexible';
import type { Config } from '../config.ts';
import type { Logger } from '../log.ts';

type Database = Config['database'];
/** The pool's type, so nothing else needs to import the driver (L4). */
export type Pool = pg.Pool;
/** The queue's type, so nothing else imports pg-boss (L4). */
export type JobQueue = PgBoss;
/** pg-boss's own tables live in this schema, created by an owner migration (ADR-002 §4), never by the app. */
const JOB_QUEUE_SCHEMA = 'pgboss';

/** The job queue on its own pool of 4 (ADR-004 §2), with the same three timeouts. It never migrates or reindexes:
 * the runtime login has no DDL and owns no index (ADR-005, RAD-24). */
export function createJobQueue(db: Database, log: Logger): JobQueue {
  const boss = new PgBoss({
    connectionString: db.url, max: 4, connectionTimeoutMillis: db.poolWaitMs, schema: JOB_QUEUE_SCHEMA,
    // Options the URL carries are kept, as the pool keeps them (the tests run as the app login with `-c role=`).
    options: [new URL(db.url).searchParams.get('options'), `-c statement_timeout=${db.statementTimeoutMs}`,
      `-c lock_timeout=${db.lockTimeoutMs}`, `-c idle_in_transaction_session_timeout=${db.idleTxTimeoutMs}`]
      .filter(Boolean).join(' '),
    migrate: false, createSchema: false, reindex: false,
  });
  // RC-078: without a listener, pg-boss's 'error' event (a lost connection, a failed poll) would end the process.
  boss.on('error', (err) => log.error('job queue error; it retries on its next poll', err));
  return boss;
}

// The library names its statements (`rlflx-get`, ...). A named statement is prepared on one connection, which a transaction-mode
// pooler (RAD-175) hands to another client ("prepared statement already exists"), so every query of the store goes out unnamed.
export class UnnamedStore extends RateLimiterPostgres {
  override _query(q: { name?: string; text: string; values?: unknown[] }): Promise<unknown> {
    return super._query({ text: q.text, ...(q.values === undefined ? {} : { values: q.values }) });
  }
}

const connection = (db: Database) => ({
  connectionString: db.url,
  connectionTimeoutMillis: db.poolWaitMs,
  // ADR-002 §4: every connection carries the three timeouts, so no statement, lock wait or idle transaction is endless.
  statement_timeout: db.statementTimeoutMs,
  lock_timeout: db.lockTimeoutMs,
  idle_in_transaction_session_timeout: db.idleTxTimeoutMs,
});

/** `idleMs` is for a serverless function on the session pooler (RAD-175): an idle connection is given back after that long, so a
 * warm instance doesn't hold a pooler slot it isn't using. Left out, the driver's own default applies (a process that lives on). */
export function createPool(db: Database, log: Logger, { idleMs }: { idleMs?: number } = {}): pg.Pool {
  const pool = new pg.Pool({ ...connection(db), max: db.poolMax, ...(idleMs === undefined ? {} : { idleTimeoutMillis: idleMs, allowExitOnIdle: true }) });
  // RC-078: an idle connection dropped by a database restart is reported here. Without a listener, Node would end
  // the process; with one, the pool discards that connection and opens a new one on next use.
  pool.on('error', (err) => log.error('database connection lost; the pool will reconnect', err));
  // Every transaction sets its own timeouts too, so a pooler in transaction mode (RAD-175) that drops the startup ones changes nothing.
  TIMEOUT_DEFAULTS.set(pool, { statementMs: db.statementTimeoutMs, lockMs: db.lockTimeoutMs, idleTxMs: db.idleTxTimeoutMs });
  return pool;
}

/** The Drizzle client on the pool (RAD-26). The schema argument is for tests with tables of their own. */
export function createDatabase(pool: pg.Pool, schema: Readonly<Record<string, unknown>> = SCHEMA): Drizzle {
  releaseWhenLost(pool);
  return drizzle({ client: pool, schema, casing: 'snake_case' });
}

// A lost checked-out connection is released here with its error, so the pool drops it and the holder's later release
// does nothing. pg-pool listens only while a connection is idle (else an unhandled 'error'), and Drizzle 0.45.4 sends
// BEGIN before its try/finally, so a connection lost on BEGIN would leak its slot (RAD-97's fault injection).
function releaseWhenLost(pool: pg.Pool): void {
  const lost = new WeakMap<pg.PoolClient, (err: Error) => void>();
  pool.on('acquire', (client) => {
    const onLost = (err: Error) => {
      const release = client.release;
      client.release = () => undefined;
      release(err);
    };
    lost.set(client, onLost);
    client.on('error', onLost);
  });
  pool.on('release', (_err, client) => {
    const onLost = lost.get(client);
    if (onLost !== undefined) client.removeListener('error', onLost);
    lost.delete(client);
  });
}

/** Opens and closes a new connection, never a pooled one, which could look alive after the database went away.
 * No SQL is sent (L2, L3). */
export async function ping(db: Database): Promise<void> {
  const client = new pg.Client(connection(db));
  // A failed connect emits 'error' as well as rejecting; the rejection is what the caller handles.
  client.on('error', () => undefined);
  try {
    await client.connect();
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The health check: one ping at a time, its result reused for `ttlMs` after it settles, so at most one connection
 * per `ttlMs`. */
export function createHealthCheck(db: Database,
  { ttlMs = 1500, now = () => performance.now(), probe = ping }: { ttlMs?: number; now?: () => number;
    probe?: (db: Database) => Promise<void> } = {},
): () => Promise<void> {
  let pending: Promise<void> | null = null;
  let last: Promise<void> | null = null;
  let settledAt = 0;
  return () => {
    if (pending !== null) return pending;
    if (last !== null && now() - settledAt < ttlMs) return last;
    const run = probe(db).finally(() => {
      settledAt = now();
      pending = null;
    });
    pending = run;
    last = run;
    return run;
  };
}

/** One use of the shared store. `failOpen` lets a use through when the store can't answer: only the alert repeat
 * check, where a lost alert is worse than a repeated one; every limit on a request fails closed. */
type LimitSpec = { prefix: string; points: number; windowSeconds: number; blockSeconds: number; failOpen?: boolean };

/** Counts uses per key. Each answer is how many seconds the key must wait, 0 when it may go now. */
export type Limiter = {
  wait(key: string): Promise<number>;
  /** Counts one use and answers the wait after it. */
  hit(key: string): Promise<number>;
  reset(key: string): Promise<void>;
};

export type LimiterStore = { limiter(spec: LimitSpec): Limiter; end(): Promise<void> };

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

/**
 * The shared rate-limit store (ADR-003, RAD-32): `ratelimit.limits` on its own pool of 2 (ADR-004's budget), failing
 * closed. Keys are stored as HMAC-SHA256 under RATE_LIMIT_KEY (RAD-73), so an email or IP can't be read back by
 * guessing; rotating the secret resets the counts.
 */
export function createLimiterStore(db: Database, log: Logger, keySecret: string): LimiterStore {
  const secret = Buffer.from(keySecret, 'base64');
  const keyOf = (key: string) => createHmac('sha256', secret).update(key).digest('hex');
  const pool = new pg.Pool({ ...connection(db), max: Math.min(2, db.poolMax) });
  pool.on('error', (err) => log.error('rate-limit store connection lost; the pool will reconnect', err));
  return {
    limiter({ prefix, points, windowSeconds, blockSeconds, failOpen = false }: LimitSpec): Limiter {
      const rl = new UnnamedStore({ storeClient: pool, schemaName: 'ratelimit', tableName: 'limits',
        tableCreated: true, keyPrefix: prefix, points, duration: windowSeconds, blockDuration: blockSeconds });
      const closed = (err: unknown): number => {
        log.error(`rate-limit store did not answer for ${prefix}; ${failOpen ? 'letting it through (fails open)'
          : 'refusing (fails closed)'}`, err);
        return failOpen ? 0 : blockSeconds;
      };
      return {
        async wait(key) {
          try {
            const res = await rl.get(keyOf(key));
            return res !== null && res.consumedPoints > points ? seconds(res.msBeforeNext) : 0;
          } catch (err) {
            return closed(err);
          }
        },
        async hit(key) {
          try {
            await rl.consume(keyOf(key));
            return 0;
          } catch (err) {
            return err instanceof RateLimiterRes ? seconds(err.msBeforeNext) : closed(err);
          }
        },
        async reset(key) {
          await rl.delete(keyOf(key));
        },
      };
    },
    end: () => pool.end(),
  };
}
