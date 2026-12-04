// A list query's conditions (M1-29), from Drizzle's operators alone (ADR-002 §3). Each is `undefined` when its filter
// is empty, which `and()` drops.
import { addDays, indiaTimeToMoment } from '@radcore/lib-common';
import { and, eq, gt, gte, ilike, lt, lte, or, type AnyColumn, type SQL } from 'drizzle-orm';

/** LIKE's own characters as literal text: a search for "50%" or "a_b" finds those, not every row (RC-203). */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** `filter.search`: each word in one of the columns, any case, by ILIKE, which a trigramIndex serves. A word under 3
 * characters has no trigrams, so the index reads all of itself for it. */
export function searchWords(columns: readonly [AnyColumn, ...AnyColumn[]], text: string | undefined): SQL | undefined {
  const words = (text ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.length === 0) return undefined;
  return and(...words.map((w) => or(...columns.map((c) => ilike(c, `%${escapeLike(w)}%`)))));
}

/** A date column between two dates, both included, compared as they are, so the column's index is used (RC-202). */
export function onDates(column: AnyColumn, range: { from?: string | undefined; to?: string | undefined }): SQL | undefined {
  return and(range.from ? gte(column, range.from) : undefined, range.to ? lte(column, range.to) : undefined);
}

/** A timestamp column on India dates, both included. The dates become moments, never the column, so its index is used
 * (RC-202, RC-204). */
export function onIndiaDays(column: AnyColumn, range: { from?: string | undefined; to?: string | undefined }): SQL | undefined {
  return and(
    range.from ? gte(column, indiaTimeToMoment(`${range.from}T00:00`)) : undefined,
    range.to ? lt(column, indiaTimeToMoment(`${addDays(range.to, 1)}T00:00`)) : undefined,
  );
}

/** The rows after a page's last one, for keyset paging (ADR-002): `d < x or (d = x and id < i)` for newest first. The key
 * ends in a unique column, and every key column must be NOT NULL: a null key would drop out of every later page. */
export function after(key: readonly [AnyColumn, ...AnyColumn[]], values: readonly unknown[] | undefined,
  direction: 'asc' | 'desc'): SQL | undefined {
  if (values === undefined) return undefined;
  if (values.length !== key.length) throw new TypeError('A page cursor has one value per sort column');
  if (values.some((v) => v === null || v === undefined)) throw new TypeError('A page cursor has no null sort value');
  const past = direction === 'desc' ? lt : gt;
  const branches = key.map((column, i) =>
    and(...key.slice(0, i).map((c, j) => eq(c, values[j])), past(column, values[i])));
  return or(...branches);
}
