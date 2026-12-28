// Closing the opening import (RAD-170; ADR-009 §14), with the check lib-accounts can't make: opening_balances are
// lib-stock's. A document still waiting could never be approved or rejected once closed, so the close refuses first; and
// a close can't be undone, so it also refuses until every step that posts has been imported.
import { openingBalances, stockTx } from '@radcore/db/stock';
import { closeOpening, lockPeriod, refuseIfOpeningClosed, vyaparOpenDocuments, vyaparTds } from '@radcore/lib-accounts';
import { AppError, holdTurn, importCommitted, type Ctx } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';
import { vyaparOpeningBalancesContract, vyaparOpeningStockContract } from '../contract/opening.ts';

// The steps that must be committed, as the person reads them. Parties and items need no check: each step waits for the
// one before. Every one, since rejecting an earlier one undoes its commit while later ones stay.
const STEPS = [[vyaparOpeningStockContract.step, 'opening stock'], [vyaparOpeningBalancesContract.step, 'account balances'],
  [vyaparOpenDocuments.step, 'open documents'], [vyaparTds.step, 'TDS so far']] as const;

/** POST /opening/close: refused while any opening document waits or a step is missing, then lib-accounts' closeOpening. */
export async function closeOpeningImport(ctx: Ctx): ReturnType<typeof closeOpening> {
  refuseIfOpeningClosed(ctx);
  // Each step's commit holds its turn to the end (lib-platform's import job), so this waits for one in flight and sees
  // its document. The turns come before the period lock, the order the job takes them in.
  for (const [step] of STEPS) await holdTurn(ctx, `platform.import:${step}`);
  await lockPeriod(ctx, 'period');
  const [waiting] = await stockTx(ctx).select({ id: openingBalances.id }).from(openingBalances).where(eq(openingBalances.status, 'draft')).limit(1);
  if (waiting !== undefined) throw new AppError('opening_pending', 'Opening balances are waiting for approval: approve or reject them first');
  const missing: string[] = [];
  for (const [step, name] of STEPS) if (!(await importCommitted(ctx, step))) missing.push(name);
  if (missing.length > 0) throw new AppError('opening_incomplete', `Import these before closing: ${missing.join(', ')}`);
  return closeOpening(ctx);
}
