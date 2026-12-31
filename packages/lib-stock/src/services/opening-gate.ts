// The opening steps' shared gate (M5-16, RAD-162; ADR-009 §14): the cut-over date their entries are dated by, and one
// document of a kind at a time, waiting or posted. Its own file so the stock and balances steps share it without
// importing each other.
import { openingBalances, stockTx } from '@radcore/db/stock';
import { addDays, formatDate } from '@radcore/lib-common';
import { CUT_OVER_DATE, lockPeriod, refuseIfOpeningClosed } from '@radcore/lib-accounts';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, eq, inArray } from 'drizzle-orm';

export type OpeningKind = 'stock' | 'balances';
const WHAT: Readonly<Record<OpeningKind, readonly [string, string]>> = { stock: ['opening stock', 'is'], balances: ['account balances', 'are'] };

/** The day before the cut-over, which every opening entry is dated; refused while there's no cut-over date. */
export function openingDate(ctx: Ctx): string {
  const cutOver = ctx.settings.get(CUT_OVER_DATE);
  if (cutOver === null) throw new AppError('cut_over_not_set', 'Set the cut-over date in Settings first: opening balances are dated the day before it');
  return addDays(cutOver, -1);
}

/** A step's gate, for a dry run and a commit alike: the opening import still open, a cut-over date, and none of its
 * kind waiting or posted. */
export async function openingGate(ctx: Ctx, kind: OpeningKind): Promise<void> {
  refuseIfOpeningClosed(ctx);
  // The settings were read as the transaction began, so a close that committed since shows only in the lock it set,
  // read here under the lock.
  const date = openingDate(ctx);
  const through = await lockPeriod(ctx);
  const [found] = await stockTx(ctx).select({ status: openingBalances.status }).from(openingBalances)
    .where(and(eq(openingBalances.kind, kind), inArray(openingBalances.status, ['draft', 'posted']))).limit(1);
  const [what, is] = WHAT[kind];
  if (found?.status === 'draft') throw new AppError('opening_pending', `The ${what} imported before ${is} waiting for approval: approve or reject it first`);
  if (found?.status === 'posted') throw new AppError('opening_posted', `The ${what} ${is} already approved and posted`);
  // Judged last: an ordinary lock can be moved back, so it isn't the close, and a step already done says so first.
  if (through !== null && through >= date) {
    throw new AppError('period_locked', `The books are locked through ${formatDate(through)}, so nothing can be dated the day before the cut-over`);
  }
}
