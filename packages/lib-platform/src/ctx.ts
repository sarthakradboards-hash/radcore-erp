// What every service gets (ADR-001 §5, §6a, RAD-26). `ctx.tx` has no members, so a service can only hand it to its own
// module transaction (`salesTx(ctx)`) (T1).
import type { Tx } from '@radcore/db/schema';
import { indiaDate, type Sight } from '@radcore/lib-common';
import type { z } from 'zod';
import type { FileStore } from './files/store.ts';
import type { Settings } from './settings.ts';

/** Who a request or job runs as (ADR-001 §6a). */
export type Principal =
  | { readonly kind: 'user'; readonly userId: string; readonly permissions: readonly string[];
      /** The sign-in session the request came with (RAD-34): "this device" in the sessions list. */
      readonly sessionId?: string;
      /** The person's role (RAD-35). */
      readonly role?: string;
      /** Of `permissions`, those the role holds only over the person's own records (RAD-35); the rest reach all. */
      readonly ownScope?: readonly string[] }
  | { readonly kind: 'system'; readonly name: string; readonly permissions: readonly string[] }
  /** A public link's holder (RAD-41): only the link's one action, on its one record. `permissions` is always empty. */
  | { readonly kind: 'link'; readonly linkId: string; readonly action: string; readonly recordId: string;
      readonly permissions: readonly string[] };

/** What send needs of a job contract (jobs.ts's JobContract has it); named here so ctx.ts imports no jobs.ts (D1). */
type QueuedJob<I> = { readonly name: string; readonly input: z.ZodType<I> };

/** Queues jobs in the caller's transaction, through the outbox (ADR-002 §4): a save that rolls back queues nothing. */
export type Jobs = {
  /** Checks input against the job's own schema now, so a bad payload fails the save, not the job later. */
  send<I>(job: QueuedJob<I>, input: I): Promise<void>;
};

/** The file store's signing calls (RAD-43, ADR-001 §8): local, so safe inside a transaction; the rest reach S3. */
export type Files = Pick<FileStore, 'presignUpload' | 'downloadUrl' | 'viewUrl'>;

/** A record's owner as audit rows name a principal (`user:<id>`), usually its `created_by` (RAD-35). */
export type Owned = { readonly owner: string };

/** One sign-in cookie: the token the request already holds, and a change applied once the transaction commits. */
export type SignInCookie = {
  readonly incoming: string | null;
  set(token: string, expires: Date): void;
  clear(): void;
};

/** The sign-in cookies, on the sign-in routes only (ADR-001 §7a): the session's, and the pending sign-in's between the
 * password and the second factor. */
export type SessionCookie = SignInCookie & {
  /** The request's short user-agent summary ("Chrome on Android"), with no IP. */
  readonly device: string;
  readonly pending: SignInCookie;
};

export type Ctx = {
  readonly tx: Tx;
  readonly principal: Principal;
  /** Logged with every line about this request, and recorded on audit rows. */
  readonly requestId: string;
  /** Every setting, read once when this Ctx was built (RAD-48): `ctx.settings.get(def)`. */
  readonly settings: Settings;
  /** `ctx.jobs.send(contract, input)`: the job runs after this transaction commits, never if it rolls back. */
  readonly jobs: Jobs;
  /** Only on the sign-in routes: sign-in, its second-factor steps and sign-out (ADR-001 §7a). */
  readonly cookie?: SessionCookie;
  /** `ctx.files.presignUpload(kind, type)` and `ctx.files.downloadUrl(key, name)`: links, never bytes. */
  readonly files: Files;
  /** Record scope (RAD-35, ADR-001 §6a): may this principal use `permission` on `record` (or at all, without one)? */
  can(permission: string, record?: Owned): boolean;
  /** As `can`, but a record outside the principal's scope throws not_found: the same answer as no such record, so
   * nobody learns that a record they may not see exists (404, not 403; RAD-7). */
  see(permission: string, record: Owned): void;
  /**
   * May this request be shown a kind of personal data, given a record's `seenWith` key (RAD-90)? The handler masks with
   * the same answer, so a service searching or sorting by a personal field can't disagree (the auditor on #166). Set
   * per request, Sec-Fetch-Site included (ADR-005 §7c).
   */
  readonly shows: Sight;
};

/** How audit rows and `app.principal` name a principal: `user:<id>` or `system:<name>`. */
export const principalId = (p: Principal): string =>
  (p.kind === 'user' ? `user:${p.userId}` : p.kind === 'link' ? `link:${p.linkId}` : `system:${p.name}`);
/** Today's date in India, as a business date is written. */
export const today = (): string => indiaDate(new Date());
