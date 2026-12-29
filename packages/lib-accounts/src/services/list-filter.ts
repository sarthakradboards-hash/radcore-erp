// A document list's search box and date range (RAD-208, RAD-257), for every module whose documents name a party: the
// rows whose number or party's name match what was typed, and whose business date is in the range. Never a phone, email
// or GSTIN. The rest of a list's conditions (scope, status, the page) stay in its own query.
import { onDates, searchWords } from '@radcore/db/accounts';
import type { Ctx } from '@radcore/lib-platform';
import { and, inArray, or, type AnyColumn, type SQL } from 'drizzle-orm';
import { partyIdsNamed } from './parties.ts';

/** `undefined` when neither is asked for, which `and()` drops. A draft has no number yet, so only its party's name finds it. */
export async function listFilterOf(ctx: Ctx, columns: { number: AnyColumn; partyId: AnyColumn; date: AnyColumn },
  filter: { search?: string | undefined; dates?: { from?: string | undefined; to?: string | undefined } | undefined }): Promise<SQL | undefined> {
  const byNumber = searchWords([columns.number], filter.search);
  const ids = byNumber === undefined ? [] : await partyIdsNamed(ctx, filter.search ?? '');
  const search = byNumber === undefined ? undefined : or(byNumber, ids.length === 0 ? undefined : inArray(columns.partyId, ids));
  const dates = filter.dates === undefined ? undefined : onDates(columns.date, filter.dates);
  return and(search, dates);
}
