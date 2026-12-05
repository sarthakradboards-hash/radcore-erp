// The runtime entry: starts and stops the api and worker processes. Only apps/api and apps/worker import it (L7).
// RAD-28: settings are checked before anything starts (RC-081), a stray error or a lost database connection doesn't
// end the process (RC-078), and a stop signal lets work in flight finish before exit (RC-079).
import { randomUUID } from 'node:crypto';
import { createAlerter, type Alerter } from './alerts.ts';
import type { Database } from '@radcore/db/schema';
import { ConfigError, loadConfig, LOG_LEVELS, type Config, type ProcessName } from './config.ts';
import { createDatabase, createJobQueue as createPgBoss, createPool, type JobQueue, type Pool } from './db/client.ts';
import { runInTransaction, SAMPLE_DATA_MARKER } from './db/transaction.ts';
import type { FileStore } from './files/store.ts';
import { JobRefused, type JobDefinition, type JobEnvelope, type LoadPrincipal, type OpenJob, type QueueSettings } from './jobs.ts';
import type { Logger } from './log.ts';
import { createLog } from './log/logger.ts';
import { startOutboxRelay } from './outbox.ts';

export { createAlerter, startHeartbeat, type Alerter } from './alerts.ts';
export { createAuth, type Auth } from './auth/auth.ts';
export { runBootstrapAdmin } from './auth/bootstrap.ts';
export { inviteEmailJob } from './auth/invite-email.ts';
export { pushNotificationJob } from './push-job.ts';
export { newPasswordCheckFor } from './auth/new-password.ts';
export { passwordResetEmailJob } from './auth/reset-email.ts';
export { loadPrincipal } from './auth/principal.ts';
export { authenticateSession } from './auth/sessions.ts';
export { mailerFor } from './mail.ts';
export { createDatabase, createHealthCheck } from './db/client.ts';
export { startFileStore } from './files/store.ts';
export { runInTransaction, SAMPLE_DATA_MARKER } from './db/transaction.ts';
export { relayOutbox } from './outbox.ts';

/** The apps start, run and stop the queue but can't send to it: a job is queued only through the outbox and its relay,
 * since pg-boss's data carries who queued it (RAD-44, auditor-2). */
export type AppJobQueue = Omit<JobQueue, 'send' | 'sendAfter' | 'sendThrottled' | 'sendDebounced' | 'insert' | 'publish'>;
export const createJobQueue = (database: Config['database'], log: Logger): AppJobQueue => createPgBoss(database, log);
export type { Logger } from './log.ts';
export type { Pool };

// A process that names no loader can run no job for a person: it fails closed. The worker passes loadPrincipal (RAD-35).
const refuseEveryone: LoadPrincipal = async () => null;

type QueueOptions = Omit<QueueSettings, 'deadLetter'> & { deadLetter?: string };
// pg-boss's create_queue is INSERT … ON CONFLICT DO NOTHING under an advisory lock, so two workers starting together
// both succeed. updateQueue can't change a policy, so a changed one is refused rather than silently kept.
const ensureQueue = async (queue: AppJobQueue, name: string, { policy, retries, ...rest }: QueueOptions): Promise<void> => {
  const options = { ...rest, retryLimit: retries };
  await queue.createQueue(name, { policy, ...options });
  const stored = (await queue.getQueue(name))?.policy;
  if (stored !== policy) {
    throw new Error(`job queue ${name} has policy ${String(stored)} but the job now declares ${policy}; `
      + 'a policy change needs a new queue name');
  }
  await queue.updateQueue(name, options);
};

/** RAD-44 (RC-082): start the queue and run every job, its dead-letter queue and its schedule. Returns how to stop. */
export async function runJobs(queue: AppJobQueue, jobs: readonly JobDefinition[], log: Logger,
  { db, alert = createAlerter(null, log), stopTimeoutMs = 20_000, loadPrincipal = refuseEveryone, relay = false, files }:
  { db: Database; alert?: Alerter; stopTimeoutMs?: number; loadPrincipal?: LoadPrincipal; files?: FileStore; relay?: boolean },
): Promise<Stoppable> {
  // One write transaction per attempt as the job's principal, its job id as the request id (ADR-001 §6a, RAD-44 step 3).
  const open: OpenJob = (principal, jobId, work, tx = { readOnly: false, isolation: 'read committed' }) =>
    runInTransaction(db, tx, principal, jobId, work, files);
  const run = { open, load: loadPrincipal, alert, ...(files === undefined ? {} : { files }) };
  await queue.start();
  for (const job of jobs) {
    const { deadLetter, ...settings } = job.settings;
    // Dead letters keep the job's clean-up, so a deleteOnComplete payload doesn't linger there either.
    await ensureQueue(queue, deadLetter, { ...settings, policy: 'standard', retries: 0 });
    await ensureQueue(queue, job.name, job.settings);
    await queue.work(job.name, async ([attempt]) => {
      if (attempt === undefined) return;
      try {
        await job.handle(attempt.data, attempt.id, run);
      } catch (err) {
        if (!(err instanceof JobRefused)) throw err;
        // Its enqueuer can't run it any more: retrying won't change that, so it ends here, with the alert.
        await alert(`job ${job.name} refused (job ${attempt.id}): ${err.message}`);
      }
      // pg-boss then marks the job complete with an update that finds no row; the payload is already gone.
      if (job.deleteOnComplete) await queue.deleteJob(job.name, attempt.id);
    });
    await queue.work(deadLetter, async ([dead]) => {
      if (dead === undefined) return;
      // The job's own record closed first (its `failed` step, RAD-159); the alert goes either way.
      await job.handleDead?.(dead.data, dead.id, run)
        .catch(async () => { await alert(`job ${job.name}'s failed step failed too (job ${dead.id})`); });
      // The job's name and id, never its payload.
      await alert(`job ${job.name} failed after all its attempts (job ${dead.id})`);
      if (job.deleteOnComplete) await queue.deleteJob(deadLetter, dead.id);
    });
    if (job.every !== null && job.principal.kind === 'system') {
      const envelope: JobEnvelope = { input: null, by: `system:${job.principal.name}` };
      await queue.schedule(job.name, job.every, envelope);
    }
  }
  log.info(`job queue: running ${jobs.length} job(s)`);
  // The queue object is pg-boss underneath; only the relay, inside lib-platform, uses its send.
  const relaying = relay ? startOutboxRelay(db, queue as JobQueue, log, { alert }) : null;
  return { name: 'job queue', stop: async () => {
    // The relay finishes its pass while the queue can still take its jobs (ADR-002 §4).
    await relaying?.stop();
    await queue.stop({ graceful: true, timeout: stopTimeoutMs });
  } };
}

/** Something the process stops on the way out, in the order the app returns them; the pool is closed last. */
export type Stoppable = { name: string; stop(): Promise<void> };
/** What startProcess needs from Node's `process`; tests pass a stand-in. */
export type Host = {
  env: Record<string, string | undefined>;
  on(event: string, listener: (arg: unknown) => void): unknown;
  exit(code: number): void;
};
/** ADR-004 §2: both processes exit within 30 seconds of a stop signal; compose kills at 30. */
export const STOP_GRACE_MS = 25_000;

type Start<T> = (deps: { config: Config; pool: Pool; log: Logger }) => Promise<T>;
// Needed before the settings are checked; an unknown LOG_LEVEL logs at info and loadConfig then refuses it.
const logFor = (name: ProcessName, env: Record<string, string | undefined>) =>
  createLog({ level: LOG_LEVELS.find((l) => l === env['LOG_LEVEL']) ?? 'info', service: name });

/** Check the settings, open the pool, run `start`, and stop everything cleanly on SIGTERM or SIGINT. */
export async function startProcess(name: ProcessName, start: Start<Stoppable[]>,
  { host = process, log: given, graceMs = STOP_GRACE_MS }: { host?: Host; log?: Logger; graceMs?: number } = {},
): Promise<void> {
  const log = given ?? logFor(name, host.env);
  let config: Config;
  try {
    config = loadConfig(host.env, name);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    log.error(err.message);
    host.exit(1);
    return;
  }
  const pool = createPool(config.database, log);
  const stops: Stoppable[] = [];
  let stopping = false;

  const stop = async (code: number): Promise<void> => {
    if (stopping) return;
    stopping = true;
    log.info(`${name}: stopping`);
    const deadline = setTimeout(() => {
      log.error(`${name}: still stopping after ${graceMs} ms, exiting now`);
      host.exit(1);
    }, graceMs);
    deadline.unref();
    let clean = true;
    for (const s of [...stops, { name: 'database pool', stop: () => pool.end() }]) {
      try {
        await s.stop();
      } catch (err) {
        clean = false;
        log.error(`${name}: ${s.name} did not stop cleanly`, err);
      }
    }
    clearTimeout(deadline);
    host.exit(clean ? code : 1);
  };

  host.on('SIGTERM', () => void stop(0));
  host.on('SIGINT', () => void stop(0));
  // A promise nobody awaited failed: one piece of work is lost, the process and its other work carry on.
  host.on('unhandledRejection', (reason) => log.error(`${name}: unhandled rejection, still running`, reason));
  // A throw nothing caught leaves state unknown: stop cleanly and exit 1, so the container restarts.
  host.on('uncaughtException', (err) => {
    log.error(`${name}: uncaught exception, stopping`, err);
    void stop(1);
  });

  try {
    stops.push(...(await start({ config, pool, log })));
  } catch (err) {
    log.error(`${name}: failed to start`, err);
    await stop(1);
    return;
  }
  log.info(`${name}: started (APP_ENV ${config.appEnv})`);
}

/**
 * startProcess for the Vercel test copy's serverless function (RAD-175, ADR-004 §7): runs `start` once, only for
 * APP_ENV review over a database carrying the sample-data marker; anything else is logged and thrown. No signals.
 */
/** How long a function's idle database connection is kept before it is given back to the pooler. */
export const FUNCTION_IDLE_MS = 3000;

export async function startFunction<T>(name: ProcessName, env: Record<string, string | undefined>, start: Start<T>): Promise<T> {
  const log = logFor(name, env);
  let pool: Pool | undefined;
  try {
    const config = loadConfig(env, name);
    if (config.appEnv !== 'review') throw new Error(`a ${name} function runs only on the test copy (APP_ENV review), not ${config.appEnv}`);
    // A few seconds idle and the connection goes back to the session pooler, whose slots are few (docs/test-copy.md).
    pool = createPool(config.database, log, { idleMs: FUNCTION_IDLE_MS });
    const marked = await runInTransaction(createDatabase(pool), { readOnly: true, isolation: 'read committed' },
      { kind: 'system', name: `${name}-start`, permissions: [] }, randomUUID(), async (ctx) => ctx.settings.get(SAMPLE_DATA_MARKER) !== null);
    if (!marked) throw new Error('the database has no sample-data marker: the test copy runs over sample data only (ADR-004 §7)');
    const started = await start({ config, pool, log });
    log.info(`${name}: started as a function (APP_ENV ${config.appEnv})`);
    return started;
  } catch (err) {
    log.error(`${name}: the function did not start`, err);
    // A failed start may be tried again (startOnDemand), so its pool mustn't keep a pooler connection open.
    await pool?.end().catch(() => undefined);
    throw err;
  }
}

/** A function's start, shared by the requests waiting on it; a failed one (a cold pooler connect timing out) is tried
 * again on the next request, rather than leaving the instance answering 500. */
export function startOnDemand<T>(start: () => Promise<T>): () => Promise<T> {
  let started: Promise<T> | undefined;
  return () => (started ??= start().catch((err: unknown) => {
    started = undefined;
    throw err;
  }));
}
