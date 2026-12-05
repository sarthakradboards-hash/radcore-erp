// Search across the app (RAD-208): the parties a person may read whose name matches, or whose GSTIN is the text typed.
import { accountsTx, parties, searchWords } from '@radcore/db/accounts';
import type { Ctx } from '@radcore/lib-platform';
import { and, asc, eq, isNull, or } from 'drizzle-orm';

/** At most `limit` parties by name, for the search box; none for someone without parties:read. A system party (the Counter customer) is not one to jump to. */
export async function findParties(ctx: Ctx, text: string, limit: number): Promise<{ id: string; title: string; detail: string | null }[]> {
  const words = searchWords([parties.name], text);
  if (words === undefined || !ctx.can('parties:read')) return [];
  return accountsTx(ctx).select({ id: parties.id, title: parties.name, detail: parties.city }).from(parties)
    .where(and(or(words, eq(parties.gstin, text.trim().toUpperCase())), isNull(parties.systemKey))).orderBy(asc(parties.name), asc(parties.id)).limit(limit);
}
