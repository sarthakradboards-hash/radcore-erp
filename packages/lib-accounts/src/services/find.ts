// Search across the app (RAD-208): the parties a person may read whose name matches, or whose GSTIN is the text typed.
import { accountsTx, parties, searchWords } from '@radcore/db/accounts';
import type { Ctx } from '@radcore/lib-platform';
import { and, asc, eq, isNull, or } from 'drizzle-orm';
import { searchTiers } from './parties.ts';

/** At most `limit` parties, in searchTiers' order, for the search box; none for someone without parties:read. Only the name goes: the city and the rest are pii() and masked on the party read, which search doesn't do. A system party (the Counter customer) is not one to jump to. */
export async function findParties(ctx: Ctx, text: string, limit: number): Promise<{ id: string; title: string; detail: string | null }[]> {
  const words = searchWords([parties.name], text);
  if (words === undefined || !ctx.can('parties:read')) return [];
  const rows: { id: string; title: string }[] = [];
  for (const tier of searchTiers(text)) {
    if (rows.length === limit) break;
    rows.push(...await accountsTx(ctx).select({ id: parties.id, title: parties.name }).from(parties)
      .where(and(or(words, eq(parties.gstin, text.trim().toUpperCase())), isNull(parties.systemKey), tier))
      .orderBy(asc(parties.name), asc(parties.id)).limit(limit - rows.length));
  }
  return rows.map((r) => ({ ...r, detail: null }));
}
