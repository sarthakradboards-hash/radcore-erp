// The opaque page cursor (M1-29, ADR-002's worked example): `next` is base64url of the page's last sort key, never
// trusted. Even an edited cursor only says where the page starts: every page applies the person's scope.
import { idString, MAX_CURSOR_LENGTH } from '@radcore/lib-common';
import { eq, type AnyColumn, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { principalId, type Ctx } from './ctx.ts';
import { AppError } from './errors.ts';

/**
 * A list's record scope (RAD-35, ADR-001 §6a): the condition every list adds, so a key held only over the person's own
 * records shows no one else's. `owner` names the owner as audit rows do (`user:<id>`), usually `created_by`.
 */
export function listScope(ctx: Ctx, permission: string, owner: AnyColumn): SQL | undefined {
  const p = ctx.principal;
  if (!p.permissions.includes(permission)) throw new AppError('forbidden', 'You may not see this list');
  // A link's holder holds no key (ADR-001 §6a), so it was refused above; it never lists (RAD-41).
  if (p.kind === 'link') throw new AppError('forbidden', 'You may not see this list');
  if (p.kind === 'system' || !(p.ownScope ?? []).includes(permission)) return undefined;
  return eq(owner, principalId(p));
}

/** A list's sort key, as its last row holds it: `{ invoiceDate: '2026-11-07', id: '…' }`. No nulls; short columns
 * only (a cursor is at most 512 characters); a timestamp as the column's own text (momentKey). */
export type SortKey = Readonly<Record<string, string | number | boolean>>;

// PostgreSQL's timestamptz text, as drizzle's `timestamp({ mode: 'string' })` reads it: up to six fraction digits.
const PG_MOMENT = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d)?$/;
// An ISO moment, as Date#toISOString writes it: milliseconds only.
const ISO_MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

/** A timestamp in a page cursor, as the column's text, keeping PostgreSQL's microseconds: one transaction's rows share
 * now(), and a Date's milliseconds would make the next page skip the rest of them (auditor-2 on #109). */
export const momentKey = () => z.string().regex(PG_MOMENT, 'Not a page position');

/** A timestamptz column's text as the ISO moment an answer carries (momentString), to the millisecond. */
export const isoMoment = (pgText: string): string =>
  new Date(pgText.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')).toISOString();

const BASE64URL = new RegExp(`^[A-Za-z0-9_-]{1,${String(MAX_CURSOR_LENGTH)}}$`);

const refused = () => new AppError('invalid_input', 'Some of what was sent needs correcting',
  [{ path: ['after'], code: 'bad_cursor', message: 'This page link is out of date. Start the list again.' }]);

/** The `next` for a page whose last row has this key; a too-long one throws here, in the list's own test, rather than
 * letting page 2 answer 400 (auditor-2 on #83). */
export function encodeCursor(key: SortKey): string {
  if (Object.values(key).some((v) => typeof v === 'string' && ISO_MOMENT.test(v))) {
    throw new TypeError('A timestamp sort key is the column\'s own text (momentKey), not a Date\'s ISO string');
  }
  const cursor = Buffer.from(JSON.stringify(key)).toString('base64url');
  if (cursor.length > MAX_CURSOR_LENGTH) {
    throw new TypeError(`A page cursor is at most ${String(MAX_CURSOR_LENGTH)} characters: sort by a shorter column`);
  }
  return cursor;
}

/** The page key of a list newest first by business date, then by when it was saved: most documents'. */
export const DATED_PAGE_KEY = z.object({ date: z.iso.date(), at: momentKey(), id: z.uuid() });
/** The page key of a list newest first by when it was saved. */
export const MOMENT_PAGE_KEY = z.object({ at: momentKey(), id: z.uuid() });

/** The sort key an `after` holds (decodeCursor), or undefined on the first page. */
export const cursorOf = <S extends z.ZodType>(schema: S, after: string | undefined): z.output<S> | undefined =>
  after === undefined ? undefined : decodeCursor(schema, after);

/** One page of `rows`, read with `.limit(limit + 1)`, and its `next`: the last row's sort key, or null on the last page. */
export function pageRows<R>(rows: readonly R[], limit: number, keyOf: (last: R) => SortKey): { page: R[]; next: string | null } {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { page, next: rows.length > limit && last !== undefined ? encodeCursor(keyOf(last)) : null };
}

/** The cursor schema of a list sorted by `sort` (RAD-47): column, direction, the last row's value and `id`, so a cursor
 * made under another sort answers 400 like any bad cursor. */
export const sortedCursor = <V extends z.ZodType>(sort: { column: string; desc: boolean }, value: V) =>
  z.strictObject({ column: z.literal(sort.column), desc: z.literal(sort.desc), value, id: idString() });

/** The sort key an `after` cursor holds, checked by the list's own schema; anything else is 400 invalid_input. */
export function decodeCursor<S extends z.ZodType>(schema: S, cursor: string): z.output<S> {
  if (!BASE64URL.test(cursor)) throw refused();
  const bytes = Buffer.from(cursor, 'base64url');
  // Node's decoder skips what it can't read, so a cursor is accepted only in the exact form encodeCursor writes.
  if (bytes.toString('base64url') !== cursor) throw refused();
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw refused();
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw refused();
  return parsed.data;
}
