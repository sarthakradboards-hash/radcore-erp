// Inviting, deactivating and reactivating people (RAD-36, M1-14, M1-18, RC-033), under the same rule as a role change:
// nobody but the owner gives a role, or acts on someone in one, whose keys they don't all hold, and only an admin or the
// owner does it for admin or owner.
// Nobody deactivates themselves or the last admin. Deactivating ends every session and spends every open invite and
// reset link, so a disabled person can't get back in by any route. Each change is audited through the users trigger,
// and a reason the contract asks for is kept with its audit rows by the handler.
import { type In, normaliseEmail, type Out } from '@radcore/lib-common';
import { invites, passwordResets, platformTx, roles, users } from '@radcore/db/platform';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { deactivateUser, inviteUser, reactivateUser, resendInvite } from '../contract.ts';
import type { Ctx } from '../ctx.ts';
import { AppError, found } from '../errors.ts';
import { INVITE_EMAIL } from './invite-email.ts';
import { callerOf, keysByRole, mayGive } from './roles-admin.ts';
import { endSessionsOf, notSelf } from './sessions.ts';

const ADMIN = 'admin';
const notGrantable = () => new AppError('role_not_grantable', 'You can only act on a role whose permissions you hold yourself');

/** POST /admin/users (users:write): a new person, invited by email; they choose their own password (M1-14). */
export async function invitePerson(ctx: Ctx, { email, displayName, role }: In<typeof inviteUser>): Promise<Out<typeof inviteUser>> {
  const caller = await callerOf(ctx);
  const tx = platformTx(ctx);
  const [known] = await tx.select({ key: roles.key }).from(roles).where(eq(roles.key, role)).limit(1);
  if (known === undefined) {
    throw new AppError('invalid_input', 'Choose a role from the list', [{ path: ['role'], code: 'unknown_role', message: 'Not a role' }]);
  }
  if (!mayGive(caller, role, await keysByRole(tx))) throw notGrantable();
  const address = normaliseEmail(email);
  const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.emailKey, address)).limit(1);
  if (taken !== undefined) throw new AppError('email_taken', 'Someone already has this address');
  const [person] = await tx.insert(users).values({ email: address, displayName, role, roleSince: new Date() })
    .returning({ id: users.id });
  const id = person?.id ?? '';
  await ctx.jobs.send(INVITE_EMAIL, { userId: id });
  return { id };
}

/** POST /admin/users/:id/invite (users:write): a new link for someone still invited; the old one stops working, so
 * only someone who may give their role resends it (the auditor on #143). */
export async function resendPersonInvite(ctx: Ctx, { id }: In<typeof resendInvite>): Promise<Out<typeof resendInvite>> {
  const caller = await callerOf(ctx);
  const tx = platformTx(ctx);
  const person = await found(tx.select({ status: users.status, role: users.role }).from(users).where(eq(users.id, id)).limit(1), 'There is no such person');
  if (!mayGive(caller, person.role, await keysByRole(tx))) throw notGrantable();
  if (person.status !== 'invited') throw new AppError('not_invited', 'This person has already set up their account');
  await ctx.jobs.send(INVITE_EMAIL, { userId: id });
  return {};
}

/** POST /admin/users/:id/deactivate (users:write): no sign-in, no session, no open link. */
export async function deactivatePerson(ctx: Ctx, { id }: In<typeof deactivateUser>): Promise<Out<typeof deactivateUser>> {
  notSelf(ctx, id, 'Nobody deactivates their own account');
  return switchOff(ctx, id, true);
}

/** A leaver's sign-in goes off by the same path as an admin's deactivation, with no caller to check (the exit job's, RAD-219):
 * someone has to stay an admin, so an exit that would leave none waits as a failed job. An already-disabled sign-in is left. */
export async function disableSignIn(ctx: Ctx, id: string): Promise<void> {
  const [u] = await platformTx(ctx).select({ status: users.status }).from(users).where(eq(users.id, id));
  if (u !== undefined && u.status !== 'disabled') await switchOff(ctx, id, false);
}

/** Whether the caller could deactivate this sign-in on the users screen: users:write, and a role whose permissions they hold themselves.
 * An exit (RAD-219) is recorded only by someone who could, since the nightly job then switches it off with no caller to check. */
export async function mayDisableSignIn(ctx: Ctx, id: string): Promise<boolean> {
  if (!ctx.can('users:write')) return false;
  const tx = platformTx(ctx);
  const [target] = await tx.select({ role: users.role }).from(users).where(eq(users.id, id));
  return target === undefined || mayGive(await callerOf(ctx), target.role, await keysByRole(tx));
}

async function switchOff(ctx: Ctx, id: string, asCaller: boolean): Promise<Out<typeof deactivateUser>> {
  const tx = platformTx(ctx);
  // As a role change: the active admins are locked first, in one order, and the caller is read after the lock.
  const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, ADMIN), eq(users.status, 'active')))
    .orderBy(asc(users.id)).for('update');
  const caller = asCaller ? await callerOf(ctx) : undefined;
  const target = await found(tx.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, id)).limit(1)
    .for('update'), 'There is no such person');
  if (caller !== undefined && !mayGive(caller, target.role, await keysByRole(tx))) throw notGrantable();
  if (target.status === 'disabled') throw new AppError('already_disabled', 'This person is already deactivated');
  if (target.role === ADMIN && target.status === 'active' && admins.filter((a) => a.id !== id).length === 0) {
    throw new AppError('last_admin', 'Someone has to stay an admin: give another person the admin role first');
  }
  const now = new Date();
  await tx.update(users).set({ status: 'disabled' }).where(eq(users.id, id));
  await tx.update(invites).set({ usedAt: now }).where(and(eq(invites.userId, id), isNull(invites.usedAt)));
  await tx.update(passwordResets).set({ usedAt: now }).where(and(eq(passwordResets.userId, id), isNull(passwordResets.usedAt)));
  return { sessionsEnded: await endSessionsOf(ctx, id, 'deactivated') };
}

/** POST /admin/users/:id/reactivate (users:write): back to active, or to invited if they never set a password. An
 * invited person gets no new link here; resend the invite for that. */
export async function reactivatePerson(ctx: Ctx, { id }: In<typeof reactivateUser>): Promise<Out<typeof reactivateUser>> {
  const caller = await callerOf(ctx);
  const tx = platformTx(ctx);
  const target = await found(tx.select({ role: users.role, status: users.status, hash: users.passwordHash }).from(users)
    .where(eq(users.id, id)).limit(1).for('update'), 'There is no such person');
  if (!mayGive(caller, target.role, await keysByRole(tx))) throw notGrantable();
  if (target.status !== 'disabled') throw new AppError('not_disabled', 'This person isn’t deactivated');
  const status = target.hash === null ? 'invited' : 'active';
  await tx.update(users).set({ status }).where(eq(users.id, id));
  return { status };
}
