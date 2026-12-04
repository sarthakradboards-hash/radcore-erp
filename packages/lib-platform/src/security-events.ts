// Security events (RAD-31, M1-13, RC-031): sign-in, a failed sign-in, a password or second-factor change, every export
// and every download leave one event_log row, written only through record_event (ADR-005 §7c) as the request's
// principal; the app can't insert, change or delete one. `detail` holds references only (M6-16): each kind's schema
// (securityEvent) is strict, so no typed email, password, code or token rides along. `userId` is the account concerned,
// which the principal can't say (a sign-in runs as system:public); null when a failed sign-in's email matched nobody.
import { addDays } from '@radcore/lib-common';
import { after, eventLog, onIndiaDays, platformTx, users } from '@radcore/db/platform';
import { recordEvent } from '@radcore/db/log-writers';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AUDIT_RANGE_MAX_DAYS, securityEvent, type listSecurityEvents } from './contract.ts';
import type { Ctx } from './ctx.ts';
import { AppError } from './errors.ts';
import { cursorOf, isoMoment, momentKey, pageRows } from './lists.ts';

export type SecurityEvent = z.input<typeof securityEvent>;

/** Who the event concerns and from what device ("Chrome on Android", never an address); either may be unknown. */
export type EventSubject = { userId: string | null; device: string | null };

/** Appends one security event in the caller's transaction: it's kept only if the work it records commits. */
export async function recordSecurityEvent(ctx: Ctx, event: SecurityEvent, subject: EventSubject): Promise<void> {
  const { kind, detail } = securityEvent.parse(event);
  await recordEvent(ctx.tx, { kind, userId: subject.userId, device: subject.device?.slice(0, 80) ?? null, detail });
}

// Both audit lists' page key: occurred_at as stored, then seq, which orders one transaction's rows (they share occurred_at).
const pageKey = z.strictObject({ occurredAt: momentKey(), seq: z.number().int().positive() });

/** An audit list's range check (at most AUDIT_RANGE_MAX_DAYS India days), then its `after` key. */
export function auditPageStart(occurred: { from: string; to: string }, cursor: string | undefined) {
  if (addDays(occurred.from, AUDIT_RANGE_MAX_DAYS - 1) < occurred.to) {
    throw new AppError('range_too_long', `Choose a range of at most ${String(AUDIT_RANGE_MAX_DAYS)} days`);
  }
  return cursorOf(pageKey, cursor);
}

type Input = z.output<typeof listSecurityEvents.input>;
type Output = z.input<typeof listSecurityEvents.output>;

/** listSecurityEvents (audit:read): newest first. */
export async function listSecurityEventsPage(ctx: Ctx, input: Input): Promise<Output> {
  const { occurred, kind, principal } = input.filter;
  const key = auditPageStart(occurred, input.after);
  const rows = await platformTx(ctx).select({
    id: eventLog.id, occurredAt: eventLog.occurredAt, seq: eventLog.seq, kind: eventLog.kind, userId: eventLog.userId,
    device: eventLog.device, detail: eventLog.detail, createdBy: eventLog.createdBy, displayName: users.displayName,
  }).from(eventLog).leftJoin(users, eq(users.id, eventLog.userId))
    .where(and(
      onIndiaDays(eventLog.occurredAt, occurred),
      kind === undefined ? undefined : eq(eventLog.kind, kind),
      principal === undefined ? undefined : eq(eventLog.userId, principal),
      after([eventLog.occurredAt, eventLog.seq], key && [key.occurredAt, key.seq], 'desc'),
    ))
    .orderBy(desc(eventLog.occurredAt), desc(eventLog.seq))
    .limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ occurredAt: last.occurredAt, seq: last.seq }));
  return {
    items: page.map((r) => ({
      id: r.id,
      occurredAt: isoMoment(r.occurredAt),
      principal: principalOf(r.userId, r.displayName, r.createdBy),
      device: r.device ?? '',
      ...securityEvent.parse({ kind: r.kind, detail: r.detail }),
    })),
    next,
  };
}

// The account concerned; else a system principal that did it (a job's export); else nobody (an unmatched sign-in).
function principalOf(userId: string | null, displayName: string | null, createdBy: string): Output['items'][number]['principal'] {
  if (userId !== null) return { kind: 'user', id: userId, displayName };
  if (createdBy.startsWith('system:') && createdBy !== 'system:public') {
    return { kind: 'system', id: createdBy.slice('system:'.length), displayName: null };
  }
  return null;
}
