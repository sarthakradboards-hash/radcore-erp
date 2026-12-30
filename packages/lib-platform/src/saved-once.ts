// Saved-once (ADR-001 §6, §7a; RAD-27, RC-132): a write sent twice with the same Idempotency-Key runs once. The key is
// claimed in the write's own transaction, before the service runs, under the table's primary key, so a second request
// waits for the first, then replays its answer (committed) or runs (rolled back). The key is scoped to principal and
// route, and bound to the body. Every signed-out caller runs as `system:public`, so their keys share one scope: a
// public route's answer must hold nothing personal, since anyone who learned the key could replay it.
import { createHash } from 'node:crypto';
import { platformTx, savedOnce } from '@radcore/db/platform';
import { and, eq, lt } from 'drizzle-orm';
import { principalId, type Ctx } from './ctx.ts';
import { AppError } from './errors.ts';
import { scheduledJob } from './jobs.ts';

const HOUR_MS = 3_600_000;
/** A screen retries within minutes; an offline client syncs days later (RAD-27). */
export const SAVED_ONCE_KEEP_MS = { screen: 48 * HOUR_MS, sync: 30 * 24 * HOUR_MS } as const;
export type SavedOnceClass = keyof typeof SAVED_ONCE_KEEP_MS;

export type SavedOnceClaim = {
  /** `METHOD /path`, the contract's own path, never the request's. */
  route: string;
  key: string;
  /** The checked input, whose hash binds the key to this body. */
  input: unknown;
  class?: SavedOnceClass;
  /** false for a route whose answer holds a secret (RAD-32): the key is claimed, the answer never stored. */
  storesAnswer?: boolean;
};

/** Either the earlier answer to replay, or a fresh claim, whose answer `keep` stores before commit. */
export type SavedOnce =
  | { readonly replay: true; readonly answer: unknown }
  | { readonly replay: false; keep(answer: unknown): Promise<void> };

const hashOf = (input: unknown): string => createHash('sha256').update(JSON.stringify(input) ?? '').digest('hex');

/** Claims `key` for this request, in `ctx`'s transaction. Call it first, before the service writes anything. */
export async function claimSavedOnce(ctx: Ctx, claim: SavedOnceClaim): Promise<SavedOnce> {
  const tx = platformTx(ctx);
  const principal = principalId(ctx.principal);
  const inputHash = hashOf(claim.input);
  const expiresAt = new Date(Date.now() + SAVED_ONCE_KEEP_MS[claim.class ?? 'screen']);
  const thisKey = and(eq(savedOnce.principal, principal), eq(savedOnce.route, claim.route), eq(savedOnce.key, claim.key));

  // Waits here while another transaction holds the same key, then inserts (it rolled back) or skips (it committed).
  const [fresh] = await tx.insert(savedOnce).values({ principal, route: claim.route, key: claim.key, inputHash, expiresAt })
    .onConflictDoNothing().returning({ key: savedOnce.key });
  if (fresh !== undefined) {
    return {
      replay: false,
      keep: async (answer) => {
        if (claim.storesAnswer === false) return;
        await tx.update(savedOnce).set({ answer, kept: true }).where(thisKey);
      },
    };
  }

  const [earlier] = await tx.select({ inputHash: savedOnce.inputHash, answer: savedOnce.answer, kept: savedOnce.kept })
    .from(savedOnce).where(thisKey);
  // Deleted between the two statements by the clean-up job: rare, and a retry with the same key then simply runs.
  if (earlier === undefined) throw new AppError('conflict', 'This request crossed another one. Please try again');
  if (earlier.inputHash !== inputHash) {
    throw new AppError('idempotency_mismatch', 'This page has already sent a different save. Reload the page and check what was saved before trying again.');
  }
  if (!earlier.kept) {
    throw new AppError('answer_not_kept', 'This was already done, and its answer is not kept. Please start again');
  }
  return { replay: true, answer: earlier.answer };
}

/** The clean-up job (RAD-27): deletes every claimed key past its `expires_at`, so an answer is kept no longer than its
 * class allows. Hourly. */
export const savedOnceCleanup = scheduledJob('saved-once-cleanup', '17 * * * *');

export async function cleanSavedOnce(ctx: Ctx): Promise<void> {
  await platformTx(ctx).delete(savedOnce).where(lt(savedOnce.expiresAt, new Date()));
}