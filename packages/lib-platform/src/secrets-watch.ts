// The secrets expiry watch (RAD-65, RC-213): warns people while there's still time to renew an outside service's token.
// Each alert names the secret and its date, never its value or ciphertext.
import { platformTx, secrets } from '@radcore/db/platform';
import { isNotNull } from 'drizzle-orm';
import type { Ctx } from './ctx.ts';
import { scheduledJob, type JobMeta } from './jobs.ts';
import { expiringBefore } from './secrets.ts';

/** Two weeks gives time to renew a token through its provider. */
const WARN_AHEAD_MS = 14 * 86_400_000;

// Daily at 06:23 UTC, before the working day in India (11:53 IST).
export const secretsExpiryWatch = scheduledJob('secrets-expiry', '23 6 * * *');

/** Alerts once for each secret that expires within the next two weeks (or already has), soonest first. */
export async function watchSecretExpiry(ctx: Ctx, _input: object | null, { alert }: JobMeta): Promise<void> {
  const rows = await platformTx(ctx).select({ id: secrets.id, name: secrets.name, expiresAt: secrets.expiresAt })
    .from(secrets).where(isNotNull(secrets.expiresAt));
  const now = Date.now();
  const due = expiringBefore(rows.map((r) => ({ ...r, expiresAt: r.expiresAt?.toISOString() ?? null })),
    new Date(now + WARN_AHEAD_MS).toISOString());
  for (const s of due) {
    const when = Date.parse(s.expiresAt ?? '') <= now ? 'has expired' : 'expires';
    await alert(`secret ${s.name} (row ${s.id}) ${when} on ${s.expiresAt ?? 'an unreadable date'}: renew it with its provider`);
  }
}
