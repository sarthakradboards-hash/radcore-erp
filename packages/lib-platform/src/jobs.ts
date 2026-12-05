// Background jobs declared as data (RAD-44, ADR-001 §8, RC-082): each job contract names its queue, its principal
// (ADR-001 §6a), its input schema, and how it retries, times out, overlaps and is kept. The worker runs them on
// pg-boss (runtime.ts). Jobs are declared in apps/worker/src/jobs/ with defineJob(contract, service), like routes.
import type { TxSpec } from '@radcore/db/schema';
import { z } from 'zod';
import type { Alerter } from './alerts.ts';
import type { Ctx, Principal } from './ctx.ts';
import type { FileStore } from './files/store.ts';

/** Who a job runs as (ADR-001 §6a): its service gets a Ctx for that principal (RAD-44 step 3). */
export type JobPrincipal<I = unknown> =
  /** A schedule or webhook: every record, but only these permissions. */
  | { kind: 'system'; name: string; permissions: readonly string[] }
  /** Queued during a person's request: run as that person, with this permission checked again when it runs. The key,
   * or a pure function from the input to it, with no I/O (one export queue serves every list, RAD-47); a function
   * that throws fails the job, never falling back to another key. */
  | { kind: 'user'; perm: string | ((input: I) => string) };

export type JobContract<I> = {
  /** Queue name: lower-case words joined by dots or hyphens, like `sales.shopify-order`. */
  name: string;
  principal: JobPrincipal<I>;
  input: z.ZodType<I>;
  /** The job's transaction (ADR-001 §8): read committed and writable unless given (an export's: ADR-002 Exports). */
  tx?: TxSpec;
  /** Attempts after the first. Default 3. */
  retries?: number;
  /** First wait before a retry, doubling each time. Default 30 seconds. */
  retryDelaySeconds?: number;
  /** An attempt still running after this fails and is retried. Default 300 seconds. */
  timeoutSeconds?: number;
  /** Overlap guard: at most one attempt runs at a time, however many are queued. */
  oneAtATime?: boolean;
  /** Run on this cron schedule (five fields, so at most once a minute). */
  every?: string;
  /** Delete the job row, payload and all, once it completes (failed ones at the next clean-up): for payloads that must
   * not stay in the database, such as a password-reset link (RAD-32). */
  deleteOnComplete?: boolean;
};

/** Its id and the worker's alerter (RAD-65); an alert is held until the job's transaction commits (RAD-77). */
export type JobMeta = { jobId: string; alert: Alerter };

/** What pg-boss holds for every job: its input and who queued it (`user:<id>` or `system:<name>`, ADR-001 §6a). */
export type JobEnvelope = { input: unknown; by: string };
const ENVELOPE = z.object({ input: z.unknown(), by: z.string().min(1) });

/** The person a job was queued by, as they are now: null when they're gone (RAD-35 provides it; until then, null). */
export type LoadPrincipal = (by: string) => Promise<Principal | null>;

/** A job that can't run as its enqueuer: they're gone, or no longer hold its permission. It isn't retried. */
export class JobRefused extends Error {
  override name = 'JobRefused';
}

/** How the worker runs a job's service: in one transaction of kind `tx`, with a Ctx for principal (runtime.ts). */
export type OpenJob = (principal: Principal, jobId: string, work: (ctx: Ctx) => Promise<void>, tx?: TxSpec) => Promise<void>;

type JobRun = { open: OpenJob; load: LoadPrincipal; alert: Alerter; files?: FileStore };

/** Network work before the job's transaction opens (ADR-001 §8), such as an upload check; it reaches `meta.before`. */
export type BeforeJob<I, B> = (input: I, outside: { files: FileStore }) => Promise<B>;

// A worker without a file store (a test) gives afterCommit one that refuses when used; steps that touch no files run.
const noStore = (): Promise<never> => Promise.reject(new Error('this worker has no file store (RAD-43)'));
const NO_FILE_STORE: FileStore = Object.freeze({ downloadUrl: noStore, viewUrl: noStore, verifyUpload: noStore, releaseStaged: noStore, deleteStaged: noStore, presignUpload: noStore, putFile: noStore,
  readFile: noStore });

export const systemPrincipal = (name: string, permissions: readonly string[]): Principal =>
  Object.freeze({ kind: 'system', name, permissions: Object.freeze([...permissions]) });

/** A platform job on a schedule: one run at a time, as a system principal holding no permission, with no payload. */
export const scheduledJob = (name: string, every: string): JobContract<object | null> => ({ name: `platform.${name}`,
  principal: { kind: 'system', name, permissions: [] }, input: z.strictObject({}).nullable(), every, oneAtATime: true });

/** A job contract with the service that does the work. The worker runs these; nothing else calls `handle`. */
export type JobDefinition = {
  name: string;
  principal: JobPrincipal<never>;
  every: string | null;
  deleteOnComplete: boolean;
  settings: QueueSettings;
  /** Checks the envelope and its input, settles who the job runs as, then runs the service through open. */
  handle(data: unknown, jobId: string, run: JobRun): Promise<void>;
  /** A dead letter's `failed` step, in its own transaction, so what the job was for isn't left waiting (RAD-159). */
  handleDead?(data: unknown, jobId: string, run: JobRun): Promise<void>;
};

/** pg-boss's Queue options. */
export type QueueSettings = {
  policy: 'standard' | 'singleton';
  /** Attempts after the first (pg-boss's retryLimit). */
  retries: number;
  retryDelay: number;
  retryBackoff: true;
  expireInSeconds: number;
  deleteAfterSeconds: number;
  deadLetter: string;
};

const NAME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const DAY = 86_400;
const wholeNumber = (value: number, min: number, what: string): number => {
  if (!Number.isInteger(value) || value < min) throw new Error(`${what} must be a whole number of at least ${min}`);
  return value;
};

/** The queue settings a contract asks for, checked. Exported for its tests. */
export function queueSettings(c: Omit<JobContract<unknown>, 'principal' | 'input'>): QueueSettings {
  if (!NAME.test(c.name) || c.name.endsWith('.dead')) throw new Error(`job name ${JSON.stringify(c.name)} is not valid`);
  return {
    policy: c.oneAtATime === true ? 'singleton' : 'standard',
    retries: wholeNumber(c.retries ?? 3, 0, `${c.name}: retries`),
    retryDelay: wholeNumber(c.retryDelaySeconds ?? 30, 1, `${c.name}: retryDelaySeconds`),
    retryBackoff: true,
    expireInSeconds: wholeNumber(c.timeoutSeconds ?? 300, 1, `${c.name}: timeoutSeconds`),
    // pg-boss's clean-up deletes completed and failed jobs this long after they finish; 0 would mean never.
    deleteAfterSeconds: c.deleteOnComplete === true ? 1 : 7 * DAY,
    // A job that fails all its attempts goes here, and the worker raises the dead-letter alert.
    deadLetter: `${c.name}.dead`,
  };
}

/** A job for a user runs as its enqueuer as they are now, refused if they're gone or lost its permission (ADR-001 §6a). */
async function principalOf<I>(name: string, p: JobPrincipal<I>, input: I, by: string, load: LoadPrincipal): Promise<Principal> {
  if (p.kind === 'system') return systemPrincipal(p.name, p.permissions);
  const perm = typeof p.perm === 'string' ? p.perm : p.perm(input);
  const who = by.startsWith('user:') ? await load(by) : null;
  if (who === null) throw new JobRefused(`${name}: queued by ${by}, who can't be loaded as a person now`);
  if (!who.permissions.includes(perm)) throw new JobRefused(`${name}: ${by} no longer holds ${perm}`);
  return who;
}
/** A job's optional steps around its transaction (ADR-001 §8). */
export type JobSteps<I, B, R> = {
  before?: BeforeJob<I, B>;
  /**
   * After the commit, with the service's result: an outside call needing what the transaction decided (the reset email,
   * RAD-47's export upload). `again` opens one more transaction to record its outcome. A retry reruns the service too.
   */
  afterCommit?: (result: R, again: (work: (ctx: Ctx) => Promise<void>) => Promise<void>, deps: { files: FileStore }) => Promise<void>;
  /** After every attempt failed, as a system principal with no permissions (its enqueuer may be gone): it only closes
   * the job's own record (RAD-159). */
  failed?: (ctx: Ctx, input: I) => Promise<void>;
};

/** A job's contract, its service, and its optional steps around the service's transaction. */
export function defineJob<I, B = undefined, R = void>(contract: JobContract<I>,
  service: (ctx: Ctx, input: I, meta: JobMeta & { before: B }) => Promise<R>,
  { before, afterCommit, failed }: JobSteps<I, B, R> = {}): JobDefinition {
  const settings = queueSettings(contract);
  // A schedule has no person behind it, so a scheduled job runs as a system principal.
  if (contract.every !== undefined && contract.principal.kind !== 'system') {
    throw new Error(`${contract.name}: a scheduled job must declare a system principal`);
  }
  return {
    name: contract.name,
    principal: contract.principal,
    every: contract.every ?? null,
    deleteOnComplete: contract.deleteOnComplete === true,
    settings,
    // The payload is checked before any transaction opens; the service's writes commit or roll back together.
    handle: async (data, jobId, { open, load, alert, files }) => {
      const { input: raw, by } = ENVELOPE.parse(data);
      const input = contract.input.parse(raw);
      const principal = await principalOf(contract.name, contract.principal, input, by, load);
      if (before !== undefined && files === undefined) throw new Error(`${contract.name}: this worker has no file store`);
      // Outside any transaction: no connection is held while it waits on the network. Without a `before`, B is undefined.
      const done = (before === undefined || files === undefined ? undefined : await before(input, { files })) as B;
      const ran: { result?: R } = {};
      // No network call inside the transaction (ADR-001 §8, RAD-77): the service's alerts go only if its work commits.
      const held: string[] = [];
      await open(principal, jobId, async (ctx) => {
        ran.result = await service(ctx, input, { jobId, alert: async (message) => { held.push(message); }, before: done });
      }, contract.tx);
      // Before afterCommit, so they're sent even if it then fails: the work they describe has committed.
      for (const message of held) await alert(message);
      if (afterCommit !== undefined) {
        await afterCommit(ran.result as R, (work) => open(principal, jobId, work), { files: files ?? NO_FILE_STORE });
      }
    },
    ...(failed === undefined ? {} : { handleDead: async (data: unknown, jobId: string, { open }: JobRun) => {
      const input = contract.input.parse(ENVELOPE.parse(data).input);
      await open(systemPrincipal(`${contract.name}-failed`, []), jobId, (ctx) => failed(ctx, input));
    } }),
  };
}
