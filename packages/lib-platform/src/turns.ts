// A named advisory turn, for work with no row to lock yet (ADR-006 §1 step 6).
import { takeTurns } from '@radcore/db/platform';
import type { Ctx } from './ctx.ts';

/** One named turn, for work with no row to lock yet (two webhooks about one outside order): taken straight after the period, and
 * before any row, so whoever holds it never waits on an earlier class (ADR-006 §1). */
export async function holdTurn(ctx: Ctx, key: string): Promise<void> {
  await takeTurns(ctx.tx, [key]);
}
