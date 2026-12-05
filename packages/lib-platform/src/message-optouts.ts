// WhatsApp opt-outs (RAD-198, ADR-013 §1; RC-068): who asked to stop, by number. The inbound job records them from the
// customer's own message and nobody else can; every send, by click or by itself, asks first.
import { messageOptouts, platformTx } from '@radcore/db/platform';
import { eq } from 'drizzle-orm';
import type { Ctx } from './ctx.ts';
import { AppError } from './errors.ts';

/** STOP records the moment, START clears it; the row stays. A number that never wrote gets a row only from a STOP. */
export async function recordOptOut(ctx: Ctx, phone: string, out: boolean): Promise<void> {
  const tx = platformTx(ctx);
  if (out) {
    await tx.insert(messageOptouts).values({ phone, optedOutAt: new Date() })
      .onConflictDoUpdate({ target: messageOptouts.phone, set: { optedOutAt: new Date() } });
  } else await tx.update(messageOptouts).set({ optedOutAt: null }).where(eq(messageOptouts.phone, phone));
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
