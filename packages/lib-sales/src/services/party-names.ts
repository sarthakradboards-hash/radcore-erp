// The names of a page's parties, for a list of documents (M3-08). lib-accounts owns parties and answers one at a time,
// so each distinct party on the page is read once.
// shortcut: one read per distinct party; a page holds few, and a batched reader joins lib-accounts if pages grow.
import { getPartyById } from '@radcore/lib-accounts';
import { pageRows, type Ctx } from '@radcore/lib-platform';

export async function partyNames(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const id of new Set(ids)) names.set(id, (await getPartyById(ctx, { id })).name);
  return names;
}

/** One party's name, as partyNames reads it. */
export const partyName = async (ctx: Ctx, id: string): Promise<string> => (await partyNames(ctx, [id])).get(id) ?? '';

/** One page of a list newest first by date (DATED_PAGE_KEY), read with `.limit(limit + 1)`, each row with its party's name. */
export async function datedPage<R extends { id: string; partyId: string; businessDate: string; createdAt: string }>(ctx: Ctx,
  rows: readonly R[], limit: number): Promise<{ items: (R & { partyName: string })[]; next: string | null }> {
  const { page, next } = pageRows(rows, limit, (r) => ({ date: r.businessDate, at: r.createdAt, id: r.id }));
  const names = await partyNames(ctx, page.map((r) => r.partyId));
  return { items: page.map((r) => ({ ...r, partyName: names.get(r.partyId) ?? '' })), next };
}
