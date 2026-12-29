// What transfers, counts and adjustments share (M4-06, RAD-141; ADR-008 §9, §10): their places, each line's item and
// quantity, and the picks a line stores (its batches, and its serials or found units) as the engine takes them.
import { after, locations, onDates, searchWords, stockTx } from '@radcore/db/stock';
import { LOCATION_KINDS, type LocationKind } from '@radcore/lib-common';
import { AppError, cursorOf, DATED_PAGE_KEY, pageRows, type Ctx } from '@radcore/lib-platform';
import { and, desc, eq, inArray, or, type AnyColumn, type SQL } from 'drizzle-orm';
import { checkQuantity } from './items.ts';

export type Place = { id: string; name: string; kind: LocationKind; sellable: boolean };

/** A place a document names, switched on (`unknown_location`, `location_inactive`), at `path`. A service bay holds only what's fitted to a
 * job and not yet billed, so it's refused (`use_job`, ADR-011 §6) unless the caller is the job's own (`bay`). */
export async function placeOf(ctx: Ctx, id: string, path: string, o: { bay?: boolean } = {}): Promise<Place> {
  const [row] = await stockTx(ctx).select({ name: locations.name, kind: locations.kind, active: locations.active }).from(locations)
    .where(eq(locations.id, id)).limit(1);
  if (row === undefined) {
    throw new AppError('unknown_location', 'There is no such location', [{ path: [path], code: 'unknown', message: 'Choose a location' }]);
  }
  if (!row.active) {
    throw new AppError('location_inactive', 'This location is switched off', [{ path: [path], code: 'inactive', message: 'Choose another location' }]);
  }
  const kind = row.kind as LocationKind;
  if (kind === 'service_bay' && o.bay !== true) {
    throw new AppError('use_job', 'The service bay takes only the parts fitted to a job', [{ path: [path], code: 'use_job', message: 'Fit the part on its job' }]);
  }
  return { id, name: row.name, kind, sellable: LOCATION_KINDS[kind].sellable };
}

/** Each place's name, by id, for a list or a document's page. */
export async function placeNames(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: locations.id, name: locations.name }).from(locations).where(inArray(locations.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Each line's item exists (`unknown_item`) and its quantity fits the item's unit (`quantity_too_precise`, `qty_not_positive`). */
export async function checkLines(ctx: Ctx, lines: readonly { itemId: string; qty: string }[]): Promise<void> {
  for (const [n, l] of lines.entries()) {
    await checkQuantity(ctx, l.itemId, l.qty).catch((e: unknown) => {
      if (!(e instanceof AppError)) throw e;
      if (e.code === 'not_found') {
        throw new AppError('unknown_item', 'There is no such item', [{ path: ['lines', n, 'itemId'], code: 'unknown', message: 'Choose an item' }]);
      }
      throw new AppError(e.code, e.message, [{ path: ['lines', n, 'qty'], code: e.code, message: e.message }]);
    });
  }
}

/** A line's batches and serials as its `picks` column keeps them. */
export type Picks<S> = { batches: { batchId: string | null; qty: string }[]; serials: S[] };
export const picksOf = <S>(json: unknown): Picks<S> => json as Picks<S>;
/** The batch ids picks name, "batch unknown" left out. */
export const batchIdsOf = (bs: readonly { batchId: string | null }[]): string[] => bs.flatMap((b) => (b.batchId === null ? [] : [b.batchId]));
/** Picked batches as a page shows them, each with its number. */
export const shownBatches = <Q>(bs: readonly { batchId: string | null; qty: Q }[], batchNos: ReadonlyMap<string, string>) =>
  bs.map((b) => ({ batchId: b.batchId, batchNo: b.batchId === null ? null : batchNos.get(b.batchId) ?? null, qty: b.qty }));
/** A line's item SKU and name, blank where unknown. */
export const skuName = (labels: ReadonlyMap<string, { sku: string; name: string }>, itemId: string) =>
  ({ sku: labels.get(itemId)?.sku ?? '', name: labels.get(itemId)?.name ?? '' });

/** A document list's keyset, newest first by date, then when it was saved, then id: the condition and the order. */
export function newestFirst(t: { businessDate: AnyColumn; createdAt: AnyColumn; id: AnyColumn }, cursor: string | undefined) {
  const key = cursorOf(DATED_PAGE_KEY, cursor);
  return { after: after([t.businessDate, t.createdAt, t.id], key && [key.date, key.at, key.id], 'desc'),
    order: [desc(t.businessDate), desc(t.createdAt), desc(t.id)] as const };
}
/** A stock list's search box and date range (RAD-260): `search` finds the document's number or the name of one of its
 * places, `dates` the business date. `undefined` when neither is asked for, which `and()` drops. */
export function stockFilter(ctx: Ctx, t: { number: AnyColumn; businessDate: AnyColumn }, places: readonly AnyColumn[],
  filter: { search?: string | undefined; dates?: { from?: string | undefined; to?: string | undefined } | undefined }): SQL | undefined {
  const byNumber = searchWords([t.number], filter.search);
  const ids = byNumber && stockTx(ctx).select({ id: locations.id }).from(locations).where(searchWords([locations.name], filter.search));
  const search = ids && or(byNumber, ...places.map((p) => inArray(p, ids)));
  return and(search, filter.dates && onDates(t.businessDate, filter.dates));
}
/** A newest-first list's page, read with `.limit(limit + 1)`, and its `next`. */
export const datedPage = <R extends { businessDate: string; createdAt: string; id: string }>(rows: readonly R[], limit: number) =>
  pageRows(rows, limit, (l) => ({ date: l.businessDate, at: l.createdAt, id: l.id }));
