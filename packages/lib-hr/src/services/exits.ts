// Leaving (ADR-014 §10, RAD-219): an exit is a kind and a last working day. The day after it the person is switched off and
// their sign-in goes by the same path an admin's deactivation takes (sessions end). Nothing is deleted (D-12); the final
// settlement is lib-payroll's.
import { employees, hrTx } from '@radcore/db/hr';
import { AppError, disableSignIn, mayDisableSignIn, today, type Ctx, type JobContract } from '@radcore/lib-platform';
import { and, eq, isNotNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import type { recordExit, withdrawExit } from '../contract.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

/** The person off, and their sign-in; a sign-in that can't go yet (the last admin) leaves them on, to be tried again tomorrow. */
async function switchOff(ctx: Ctx, id: string, userId: string | null): Promise<boolean> {
  try {
    if (userId !== null) await disableSignIn(ctx, userId);
  } catch (e) {
    if (e instanceof AppError && e.code === 'last_admin') return false;
    throw e;
  }
  await hrTx(ctx).update(employees).set({ active: false }).where(and(eq(employees.id, id), eq(employees.active, true)));
  return true;
}

/** POST /hr/employees/:id/exit (employees:write). */
export async function exit(ctx: Ctx, { id, kind, lastDay, reason }: In<typeof recordExit>): Promise<Out<typeof recordExit>> {
  const tx = hrTx(ctx);
  const [e] = await tx.select().from(employees).where(eq(employees.id, id)).for('update');
  if (e === undefined) throw new AppError('not_found', 'There is no such employee');
  if (ctx.principal.kind === 'user' && ctx.principal.userId === e.userId) throw new AppError('own_account', 'You can’t record your own exit');
  if (e.exitOn !== null) throw new AppError('exit_recorded', 'An exit is already recorded for this person');
  // The night's job switches the sign-in off with no caller to check, so only someone who could on the users screen may record the exit.
  if (e.userId !== null && !(await mayDisableSignIn(ctx, e.userId))) throw new AppError('exit_needs_admin', 'This person has a sign-in: an exit for them is recorded by someone who can deactivate users and hold their role');
  if (e.joinedOn !== null && lastDay < e.joinedOn) throw new AppError('exit_before_joined', 'The last day is before they joined', [{ path: ['lastDay'], code: 'before_joined', message: 'Choose a day after they joined' }]);
  await tx.update(employees).set({ exitOn: lastDay, exitKind: kind, exitReason: reason === undefined || reason === '' ? null : reason }).where(eq(employees.id, id));
  return { applied: lastDay < today() && await switchOff(ctx, id, e.userId) };
}

/** POST /hr/employees/:id/exit/withdraw (employees:write): before the person is switched off; the columns are audited. */
export async function withdraw(ctx: Ctx, { id }: In<typeof withdrawExit>): Promise<Out<typeof withdrawExit>> {
  const tx = hrTx(ctx);
  const [e] = await tx.select({ exitOn: employees.exitOn, active: employees.active, userId: employees.userId }).from(employees).where(eq(employees.id, id)).for('update');
  if (e === undefined) throw new AppError('not_found', 'There is no such employee');
  // Taking an exit back needs what recording it needed, and nobody keeps their own sign-in by cancelling their termination.
  if (ctx.principal.kind === 'user' && ctx.principal.userId === e.userId) throw new AppError('own_account', 'You can’t take back your own exit');
  if (e.userId !== null && !(await mayDisableSignIn(ctx, e.userId))) throw new AppError('exit_needs_admin', 'This person has a sign-in: their exit is taken back by someone who can deactivate users and hold their role');
  if (e.exitOn === null) throw new AppError('no_exit', 'No exit is recorded for this person');
  if (!e.active) throw new AppError('exit_applied', 'They are already switched off: the exit can’t be taken back');
  await tx.update(employees).set({ exitOn: null, exitKind: null, exitReason: null }).where(eq(employees.id, id));
  return {};
}

/** Each night: everyone whose last day has passed is switched off, and so is their sign-in, including one still on beside a
 * person someone marked inactive by hand. Idempotent: a sign-in already off is passed over. */
export async function applyDueExits(ctx: Ctx): Promise<void> {
  const due = await hrTx(ctx).select({ id: employees.id, userId: employees.userId }).from(employees)
    .where(and(or(eq(employees.active, true), isNotNull(employees.userId)), isNotNull(employees.exitOn), lt(employees.exitOn, today())));
  for (const p of due) await switchOff(ctx, p.id, p.userId);
}

export const exitsJob: JobContract<object | null> = {
  name: 'hr.exits',
  principal: { kind: 'system', name: 'exits', permissions: [] },
  input: z.strictObject({}).nullable(),
  every: '50 18 * * *',
  oneAtATime: true,
};

/** `user:<id>` of everyone who has left and had their sign-in: for the modules that give people work to let it go (RAD-219). */
export async function leaverUsers(ctx: Ctx): Promise<string[]> {
  const rows = await hrTx(ctx).select({ userId: employees.userId }).from(employees).where(and(eq(employees.active, false), isNotNull(employees.exitOn), isNotNull(employees.userId)));
  return rows.flatMap((r) => (r.userId === null ? [] : [`user:${r.userId}`]));
}

/** A leaver's exit, for the final settlement: the last day, and whether they are switched off yet; null with none recorded. */
export async function exitOf(ctx: Ctx, employeeId: string): Promise<{ lastDay: string; active: boolean } | null> {
  const [e] = await hrTx(ctx).select({ lastDay: employees.exitOn, active: employees.active }).from(employees).where(eq(employees.id, employeeId));
  if (e === undefined) throw new AppError('not_found', 'There is no such employee');
  return e.lastDay === null ? null : { lastDay: e.lastDay, active: e.active };
}
