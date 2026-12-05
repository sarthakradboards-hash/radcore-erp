// WhatsApp opt-outs (RAD-198, ADR-013 §1, §3; RC-068): who asked to stop, by number. The inbound job records them from the
// customer's own message and nobody else can; every send, by click or by itself, asks first.
import { messageOptouts, platformTx } from '@radcore/db/platform';
import { eq, lt } from 'drizzle-orm';
import type { Ctx } from './ctx.ts';
import { AppError } from './errors.ts';

/** A STOP or START applied by its own message's time (events apply in the provider's order, not arrival order): a word
 * older than the one on the row is ignored. The row stays; START clears `opted_out_at`. */
export async function recordOptOut(ctx: Ctx, phone: string, out: boolean, at: Date): Promise<void> {
  await platformTx(ctx).insert(messageOptouts).values({ phone, wordAt: at, optedOutAt: out ? at : null })
    .onConflictDoUpdate({ target: messageOptouts.phone, set: { wordAt: at, optedOutAt: out ? at : null }, setWhere: lt(messageOptouts.wordAt, at) });
}

/** When this number opted out of WhatsApp, if it is out now. */
export async function optedOutAt(ctx: Ctx, phone: string): Promise<string | null> {
  const [row] = await platformTx(ctx).select({ at: messageOptouts.optedOutAt }).from(messageOptouts).where(eq(messageOptouts.phone, phone));
  return row?.at?.toISOString() ?? null;
}

/** Every WhatsApp send calls this with the number first. */
export async function refuseIfOptedOut(ctx: Ctx, phone: string): Promise<void> {
  if (await optedOutAt(ctx, phone) !== null) {
    throw new AppError('opted_out', 'This number opted out of WhatsApp messages', [{ path: ['id'], code: 'opted_out', message: 'Opted out of WhatsApp' }]);
  }
}
