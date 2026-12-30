'use client';
// Sign-out (M1-45, RAD-55; its button is the profile menu's item, RAD-207): end the session, clear this person's drafts, then a full page load, so nothing of theirs
// stays in this tab: not the query cache, not paused saves, not the session in memory (RAD-52's sign-out rule).
import { signOut } from '@radcore/lib-platform/contract';
import { ApiError, callContract } from '../../lib/api-client.ts';
import { drafts } from '../../lib/offline/drafts.ts';
import { assignQuietly } from '../ui/form/leave-guard.ts';

/** Ends the session and leaves. Throws, keeping drafts and staying put, when the server couldn't end it. */
export async function signOutAndLeave(userId: string, go: (url: string) => void = assignQuietly) {
  try {
    await callContract(signOut, {});
  } catch (e) {
    // Already over (timed out, or ended from another device): leaving is still right.
    if (!(e instanceof ApiError && e.code === 'signed_out')) throw e;
  }
  drafts.clearAll(userId);
  go('/sign-in');
}
