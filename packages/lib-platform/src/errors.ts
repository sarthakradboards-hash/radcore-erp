// How a service says why it refused (ADR-001 §7a, RC-216). The handler maps the failure by its code, never by its
// message: a platform code (lib-common's PLATFORM_ERRORS) answers with its own status, a code the route's contract
// lists answers 422, and any other answers 500. The message is shown to the person, so it names no stored value.
type Issue = { path: (string | number)[]; code: string; message: string };

export class AppError extends Error {
  override name = 'AppError';
  readonly code: string;
  readonly issues: readonly Issue[];
  /** Whole seconds until a retry can succeed: only on rate_limited and account_locked (ADR-001 §7a). */
  readonly retryAfterSeconds: number | undefined;
  constructor(code: string, message: string, issues: readonly Issue[] = [], retryAfterSeconds?: number) {
    super(message);
    this.code = code;
    this.issues = issues;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The first row a read found, or not_found with `message`: `const row = await found(tx.select()…, 'There is no such
 * order')`. */
export async function found<T>(rows: PromiseLike<readonly T[]>, message: string): Promise<T> {
  const [row] = await rows;
  if (row === undefined) throw new AppError('not_found', message);
  return row;
}

/** The row a read found, locked FOR UPDATE when it's to be written, or not_found with `message`. */
export const rowOf = <T>(sel: PromiseLike<readonly T[]> & { for(strength: 'update'): PromiseLike<readonly T[]> },
  forUpdate: boolean, message: string): Promise<T> => found(forUpdate ? sel.for('update') : sel, message);
/** The one row an insert's `.returning()` gave back. */
export async function insertOne<T>(insert: PromiseLike<readonly T[]>): Promise<T> {
  const [row] = await insert;
  if (row === undefined) throw new Error('the insert returned no row');
  return row;
}
/** `This <noun> is <status>, so it can’t be <what>`, as wrong_status. */
export const wrongStatus = (noun: string, status: string, what = 'changed') =>
  new AppError('wrong_status', `This ${noun} is ${status}, so it can’t be ${what}`);

/**
 * A refusal whose transaction still commits, for its record: a failed sign-in's security event (RAD-34). The handler
 * honours it only on the key-exempt routes, which claim no saved-once key; elsewhere it rolls back like any AppError.
 */
export class RecordedRefusal extends AppError {
  override name = 'RecordedRefusal';
}

/** A save made from an earlier read of a record is refused once the record has been written since (RAD-278, D-086),
 * instead of the last save winning. `sent` is the `updatedAt.toISOString()` the person's screen read, left out by a
 * caller with no earlier read of its own; `updatedAt` is the locked row's. */
export function refuseStale(sent: string | undefined, updatedAt: Date): void {
  if (sent !== undefined && sent !== updatedAt.toISOString()) {
    throw new AppError('version_changed', 'Someone changed this after you opened it. Reload to see it.');
  }
}
