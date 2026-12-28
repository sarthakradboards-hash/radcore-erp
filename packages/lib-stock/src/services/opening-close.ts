// Closing the opening import (RAD-170; ADR-009 §14), with the check lib-accounts can't make: opening_balances are
// lib-stock's. A document still waiting could never be approved or rejected once closed, so the close refuses first.
import { openingBalances, stockTx } from '@radcore/db/stock';
import { closeOpening, lockPeriod, refuseIfOpeningClosed } from '@radcore/lib-accounts';
import { AppError, holdTurn, type Ctx } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';
import { vyaparOpeningBalancesContract, vyaparOpeningStockContract } from '../contract/opening.ts';

/** POST /opening/close: refused while any opening document waits, then lib-accounts' closeOpening. */
export async function closeOpeningImport(ctx: Ctx): ReturnType<typeof closeOpening> {
  refuseIfOpeningClosed(ctx);
  // Each step's commit holds its turn to the end (lib-platform's import job), so this waits for one in flight and sees
  // its document. The turns come before the period lock, the order the job takes them in.
  for (const { step } of [vyaparOpeningStockContract, vyaparOpeningBalancesContract]) await holdTurn(ctx, `platform.import:${step}`);
  await lockPeriod(ctx, 'period');
  const [waiting] = await stockTx(ctx).select({ id: openingBalances.id }).from(openingBalances).where(eq(openingBalances.status, 'draft')).limit(1);
  if (waiting !== undefined) throw new AppError('opening_pending', 'Opening balances are waiting for approval: approve or reject them first');
  return closeOpening(ctx);
}
