// Closed after use (M5-16, RAD-162; ADR-009 §14; RC-038, GL-063): once the owner signs the opening balances' tie-out,
// someone holding migration:approve closes the opening import. The period lock moves to at least the day before the
// cut-over, so nothing else posts into the old books, and from then every import step answers opening_closed. Nothing
// in the app reopens it: the setting isn't in the settings screen's catalogue, and this route only ever sets it. A later
// fix is an ordinary document (an adjustment, a journal, a credit note).
import { addDays, dateString, indiaDate } from '@radcore/lib-common';
import { AppError, saveSetting, type Ctx } from '@radcore/lib-platform';
import type { z } from 'zod';
import type { closeOpeningContract } from '../contract-vyapar.ts';
import { CUT_OVER_DATE } from './cut-over.ts';
import { lockPeriodForMove } from './period-lock.ts';
import { setPeriodLock } from '@radcore/db/accounts';

type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** The day the opening import was closed, or null while it's open: a stored setting that isn't declared with
 * defineSetting, so it's in no catalogue and the settings screen can neither show, change nor clear it. Only
 * closeOpening writes it. */
export const OPENING_CLOSED_ON = Object.freeze({ key: 'accounts.opening_closed_on', schema: dateString().nullable(), fallback: null as string | null });

/** Every import step's gate: refused once the opening import is closed. */
export function refuseIfOpeningClosed(ctx: Ctx): void {
  const closedOn = ctx.settings.get(OPENING_CLOSED_ON);
  if (closedOn !== null) {
    throw new AppError('opening_closed', `The opening import was closed on ${closedOn}: fix anything since with an ordinary document`);
  }
}

/** POST /opening/close: the import closed today, and the period locked through at least the day before the cut-over. */
export async function closeOpening(ctx: Ctx): Promise<Out<typeof closeOpeningContract>> {
  refuseIfOpeningClosed(ctx);
  const cutOver = ctx.settings.get(CUT_OVER_DATE);
  if (cutOver === null) throw new AppError('cut_over_not_set', 'Set the cut-over date first: the import closes after it');
  const today = indiaDate(new Date());
  const dayBefore = addDays(cutOver, -1);
  if (dayBefore >= today) throw new AppError('lock_in_future', `Close the opening import after the cut-over (${cutOver}), once its tie-out is signed`);
  const lock = await lockPeriodForMove(ctx, 'period');
  const through = lock !== null && lock > dayBefore ? lock : dayBefore;
  if (through !== lock) await setPeriodLock(ctx.tx, through);
  await saveSetting(ctx, OPENING_CLOSED_ON, today);
  return { closedOn: today, lockedThrough: through };
}
