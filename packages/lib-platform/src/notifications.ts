// In-app notifications (M3-17, RAD-121, RC-142): raised inside the save, so a rollback raises none, and storing
// references only. The text is built on reading, by the kind's `describe`, with the viewer's keys but a sight that shows
// nothing (ADR-001 §7a, the architect on RAD-106). Each person reads, counts and marks only their own (the /me routes).
import type { In, Out } from '@radcore/lib-common';
import { after, notifications, platformTx, users } from '@radcore/db/platform';
import { and, desc, eq, inArray, isNull, count } from 'drizzle-orm';
import type { countMyNotifications, listMyNotifications, markMyNotificationsRead } from './contract/notifications.ts';
import type { Ctx } from './ctx.ts';
import { cursorOf, isoMoment, MOMENT_PAGE_KEY, pageRows } from './lists.ts';
import { PUSH_NOTIFICATION } from './push-job.ts';
import { MODULE_KEY } from './settings.ts';

/** One kind of notification: about a record of one table, with the words to show when the record can't be described. */
export type NotificationKind = Readonly<{
  kind: string;
  table: string;
  label: string;
  /** The text for each of these records the viewer may see; one left out of the map shows the label. */
  describe?: ((ctx: Ctx, recordIds: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined;
}>;

const TABLE = /^[a-z][a-z0-9_]*$/;
// What a notification of a kind this process doesn't know says: nothing about its record.
const UNKNOWN = 'Something needs your attention';
const kinds = new Map<string, NotificationKind>();

export function defineNotification(kind: string, spec: Omit<NotificationKind, 'kind'>): NotificationKind {
  if (!MODULE_KEY.test(kind)) throw new TypeError(`Notification kind "${kind}" must be <module>.<name> in lower case`);
  if (!TABLE.test(spec.table)) throw new TypeError(`Notification kind ${kind}: "${spec.table}" isn't a table name`);
  if (spec.label.trim() === '') throw new TypeError(`Notification kind ${kind} needs a label`);
  if (kinds.has(kind)) throw new TypeError(`Notification kind ${kind} is declared twice`);
  const def: NotificationKind = Object.freeze({ kind, ...spec });
  kinds.set(kind, def);
  return def;
}

/** Raises a notification for a person about a record, in the caller's transaction: none if the save rolls back. */
export async function notify(ctx: Ctx, kind: NotificationKind, n: Readonly<{ to: string; recordId: string; push?: string }>): Promise<void> {
  // A person who is not active (invited, disabled) gets nothing, in the app or on a phone.
  const [to] = await platformTx(ctx).select({ status: users.status }).from(users).where(eq(users.id, n.to));
  if (to?.status !== 'active') return;
  await platformTx(ctx).insert(notifications).values({ userId: n.to, kind: kind.kind, recordTable: kind.table, recordId: n.recordId });
  // `push`: the same alert to the person's phones, after this save commits (RAD-182). Only a short text, such as a Service No.
  if (n.push !== undefined) await ctx.jobs.send(PUSH_NOTIFICATION, { userId: n.to, text: n.push });
}

const viewerOf = (ctx: Ctx): string | null => (ctx.principal.kind === 'user' ? ctx.principal.userId : null);

/** GET /me/notifications/unread: how many of the viewer's own are unread. The bell asks every minute, as /me is. */
export async function unreadNotifications(ctx: Ctx): Promise<Out<typeof countMyNotifications>> {
  const me = viewerOf(ctx);
  if (me === null) return { unread: 0 };
  const [row] = await platformTx(ctx).select({ n: count() }).from(notifications)
    .where(and(eq(notifications.userId, me), isNull(notifications.readAt)));
  return { unread: row?.n ?? 0 };
}

/** GET /me/notifications: the viewer's own, newest first, then by id, so a page key is unique and paging never skips. */
export async function myNotificationsPage(ctx: Ctx, input: In<typeof listMyNotifications>): Promise<Out<typeof listMyNotifications>> {
  const me = viewerOf(ctx);
  if (me === null) return { items: [], next: null };
  const key = cursorOf(MOMENT_PAGE_KEY, input.after);
  const rows = await platformTx(ctx).select({ id: notifications.id, kind: notifications.kind, table: notifications.recordTable,
    recordId: notifications.recordId, at: notifications.at, readAt: notifications.readAt }).from(notifications)
    .where(and(eq(notifications.userId, me), input.filter.unread === true ? isNull(notifications.readAt) : undefined,
      after([notifications.at, notifications.id], key && [key.at, key.id], 'desc')))
    .orderBy(desc(notifications.at), desc(notifications.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ at: last.at, id: last.id }));
  // The viewer's keys (can, see), but a sight that shows nothing, so no describer can unmask a field, however written.
  const blind: Ctx = Object.freeze({ ...ctx, shows: () => false });
  const texts = new Map<string, string>();
  for (const kind of new Set(page.map((r) => r.kind))) {
    const describe = kinds.get(kind)?.describe;
    if (describe === undefined) continue;
    const ofKind = page.filter((r) => r.kind === kind);
    // A kind that fails shows its label, never fails the list (the auditor on #227); a savepoint keeps the tx whole.
    const ids = [...new Set(ofKind.map((r) => r.recordId))];
    const described = await platformTx(ctx).transaction(() => describe(blind, ids))
      .catch((): ReadonlyMap<string, string> => new Map());
    for (const r of ofKind) {
      const text = described.get(r.recordId);
      if (text !== undefined) texts.set(r.id, text);
    }
  }
  return {
    items: page.map((r) => ({ id: r.id, kind: r.kind, record: { table: r.table, id: r.recordId },
      text: texts.get(r.id) ?? kinds.get(r.kind)?.label ?? UNKNOWN, at: isoMoment(r.at), readAt: r.readAt?.toISOString() ?? null })),
    next,
  };
}

/** POST /me/notifications/read: these of the viewer's own, or all of them; another person's id is passed over. */
export async function markNotificationsRead(ctx: Ctx, { ids }: In<typeof markMyNotificationsRead>):
  Promise<Out<typeof markMyNotificationsRead>> {
  const me = viewerOf(ctx);
  if (me === null) return { marked: 0 };
  const marked = await platformTx(ctx).update(notifications).set({ readAt: new Date() })
    .where(and(eq(notifications.userId, me), isNull(notifications.readAt), ids === undefined ? undefined : inArray(notifications.id, ids)))
    .returning({ id: notifications.id });
  return { marked: marked.length };
}
