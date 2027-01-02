// Which of an order's lines a change keeps (RAD-278, D-101 and D-103): a booking or a delivery names an order line by its
// id, so a line that stays keeps it. A change sends no ids: a new line takes over an old one of the same item.
import { dec } from '@radcore/lib-common';

type Line = { itemId: string; qty: string; rate: string; discountPercent: string };
/** What names an old line: a live booking holds it exactly as it is; a cancelled booking or delivery holds it on the
 * order, with its item. */
export type Named = 'live' | 'past';

export const same = (a: Line, b: Line) => a.itemId === b.itemId && dec(a.qty).eq(dec(b.qty)) && dec(a.rate).eq(dec(b.rate))
  && dec(a.discountPercent).eq(dec(b.discountPercent));

/** For each new line, the old line's id it keeps (undefined: a new line); or the named old line the change would
 * change or drop. Lines something names are matched first, and an identical line before one of the same item. */
export function keptLines(old: readonly (Line & { id: string; lineNo: number })[], next: readonly Line[],
  named: ReadonlyMap<string, Named>): { ids: (string | undefined)[] } | { refused: { lineNo: number; why: Named } } {
  const ids: (string | undefined)[] = next.map(() => undefined);
  const rank = (id: string) => ({ live: 0, past: 1, none: 2 })[named.get(id) ?? 'none'];
  const first = [...old].sort((a, b) => rank(a.id) - rank(b.id) || a.lineNo - b.lineNo);
  const left = first.filter((o) => {
    const i = next.findIndex((n, at) => ids[at] === undefined && same(o, n));
    if (i >= 0) ids[i] = o.id;
    return i < 0;
  });
  for (const o of left) {
    const why = named.get(o.id);
    const i = why === 'live' ? -1 : next.findIndex((n, at) => ids[at] === undefined && n.itemId === o.itemId);
    if (i >= 0) ids[i] = o.id;
    else if (why !== undefined) return { refused: { lineNo: o.lineNo, why } };
  }
  return { ids };
}
