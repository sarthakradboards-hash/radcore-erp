// A principal as the screens show one (the audit trail, approvals): stored as a key ("user:<id>", "link:<id>",
// "system:<name>", ADR-001 §6a), answered as { kind, id, displayName }, a person's name read once per page. A display
// name isn't pii(): the people list shows it to anyone with users:read.
import { platformTx, roleGrants, users } from '@radcore/db/platform';
import { idString, type principalOut } from '@radcore/lib-common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { Ctx } from './ctx.ts';

type PrincipalOut = z.input<typeof principalOut>;

const isUserId = (s: string) => idString().safeParse(s).success;

/** Reads the names of the people among `keys` in one query, and returns how to show any of those keys. */
export async function principalsOf(ctx: Ctx, keys: readonly string[]): Promise<(key: string) => PrincipalOut> {
  const ids = [...new Set(keys.map((k) => k.replace(/^user:/, '')).filter(isUserId))];
  const names = new Map(ids.length === 0 ? [] : (await platformTx(ctx).select({ id: users.id, displayName: users.displayName })
    .from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.displayName]));
  return (key) => {
    const [kind = '', ...rest] = key.split(':');
    const id = rest.join(':');
    if (kind === 'user') return { kind: 'user', id, displayName: names.get(id) ?? null };
    return { kind: kind === 'link' ? 'link' : 'system', id, displayName: null };
  };
}

/** A person's role as it is now, by their key ("user:<id>"); anyone else has none. A maker's limits are judged by it
 * (the architect on RAD-112). */
export async function roleOf(ctx: Ctx, key: string): Promise<string | undefined> {
  const id = key.replace(/^user:/, '');
  if (!key.startsWith('user:') || !isUserId(id)) return undefined;
  const [row] = await platformTx(ctx).select({ role: users.role }).from(users).where(eq(users.id, id));
  return row?.role;
}

/** Whether this person's account exists and is on, for a library that names a person (RAD-119). */
export async function isActiveUser(ctx: Ctx, userId: string): Promise<boolean> {
  if (!isUserId(userId)) return false;
  const [person] = await platformTx(ctx).select({ id: users.id }).from(users).where(and(eq(users.id, userId), eq(users.status, 'active'))).limit(1);
  return person !== undefined;
}

/**
 * The active people whose role grants `key` at any scope, as holdsKey passes them (a lead's holder, RAD-109): ids and
 * display names only, no email or role, by name then id.
 * shortcut: not paged, as a dealership's staff is tens of people; page it if a role ever lists hundreds.
 */
export async function peopleHolding(ctx: Ctx, key: string): Promise<{ id: string; displayName: string }[]> {
  return platformTx(ctx).select({ id: users.id, displayName: users.displayName }).from(users)
    .innerJoin(roleGrants, and(eq(roleGrants.role, users.role), eq(roleGrants.permission, key)))
    .where(eq(users.status, 'active')).orderBy(asc(users.displayName), asc(users.id));
}

/** The sign-in addresses of these users by id (payslips go to a sign-in's own address, ADR-014 §9); the caller has decided they may be used. */
export async function userEmailsOf(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await platformTx(ctx).select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.email]));
}
