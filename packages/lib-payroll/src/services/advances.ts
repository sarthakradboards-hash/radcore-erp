// Giving an advance (RAD-216, ADR-014 §7): paid from Cash or a bank account and recovered from later months' pay by runs.ts.
import { payrollTx, salaryAdvances } from '@radcore/db/payroll';
import { holdPeriod, JOURNAL_SERIES, moneyAccountRefusal, postEntry } from '@radcore/lib-accounts';
import { employeeProfile, signInOf } from '@radcore/lib-hr';
import { AppError, holdSeries, today, type Ctx } from '@radcore/lib-platform';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { giveAdvance } from '../contract-runs.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** POST /payroll/advances: an advance, recovered from later months' pay. */
export async function advance(ctx: Ctx, { employeeId, amount, perMonth, accountId }: In<typeof giveAdvance>): Promise<Out<typeof giveAdvance>> {
  const user = await signInOf(ctx, employeeId);
  if (ctx.principal.kind === 'user' && ctx.principal.userId === user) throw new AppError('own_advance', 'You can’t give yourself an advance');
  if ((await employeeProfile(ctx, { id: employeeId })).exit !== null) throw new AppError('exit_recorded', 'An exit is recorded for this person: no new advance');
  await holdPeriod(ctx, today());
  if ((await moneyAccountRefusal(ctx, accountId)) !== null) throw new AppError('not_money_account', 'Pay from Cash or a bank account');
  const id = randomUUID();
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const posted = await postEntry(ctx, { kind: 'salary_advance', businessDate: today(), source: { table: 'salary_advances', id },
    lines: [{ account: { system: 'staff_advances' }, debit: amount }, { account: { id: accountId }, credit: amount }] });
  await payrollTx(ctx).insert(salaryAdvances).values({ id, employeeId, givenOn: today(), amount, perMonth, entryId: posted.id });
  return { id };
}
