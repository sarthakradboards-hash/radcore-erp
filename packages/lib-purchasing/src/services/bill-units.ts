// A bill's difference on a serialised line goes to the units of its own receipt line: to the cost of those still ours, and
// to Cost of Goods Sold for those sold or gone (ADR-006 §4, D-105). Beside bill-post.ts, which posts it.
import { dec, roundMoney, type Decimal } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { receivedUnits, shared, type StockRevalue } from '@radcore/lib-stock';
import type { Accrual } from './bill-job-work.ts';
import { zero } from './shared.ts';

const receiptLineOf = (a: Accrual) => (a.jobWork ? a.line.jobWorkReceiptLineId : a.line.receiptLineId) ?? '';
const slice = <T>(rows: readonly T[], from: Decimal, qty: Decimal): T[] =>
  rows.filter((_, n) => dec(String(n)).gte(from) && dec(String(n)).lt(from.plus(qty)));

/** Which of the bill's receipt lines brought units, and where those still ours are (their locks). `split`, called under
 * the locks, answers a line's difference `d` shared over the units it bills: the accepted ones after those billed before,
 * and the rejects the same. Units gone (sent back, written off) are billed last.
 * shortcut: which units earlier bills billed isn't recorded, so a unit gone between two part bills shifts the order; record
 * it per unit if part bills of one serialised line become common. */
export async function unitDifferences(ctx: Ctx, accruals: readonly Accrual[]) {
  const read = () => receivedUnits(ctx, accruals.map((a) => ({ receiptId: a.receiptId, lineId: receiptLineOf(a) })));
  const first = await read();
  return {
    serialised: new Set(first.map((u) => u.receiptLineId)),
    positions: first.flatMap((u) => (u.locationId === null ? [] : [{ itemId: u.itemId, locationId: u.locationId, serials: [u.serialNo] }])),
    async split(diffs: readonly { a: Accrual; d: Decimal }[]) {
      const now = await read();
      const held = new Set(first.map((u) => `${u.itemId} ${u.locationId ?? ''}`));
      const revalues: StockRevalue[] = [];
      const covered = new Map<string, Decimal>();
      let cogs = zero();
      for (const { a, d } of diffs) {
        const own = now.filter((u) => u.receiptLineId === receiptLineOf(a)).sort((x, y) => Number(x.gone) - Number(y.gone));
        const billed = [...slice(own.filter((u) => u.into !== a.rejectsLocationId), a.from, a.accepted),
          ...slice(own.filter((u) => u.into === a.rejectsLocationId), a.rejectedFrom, a.rejected)];
        const shares = shared(roundMoney(d), billed.length);
        const byPlace = new Map<string, { serialNo: string; value: (typeof shares)[number] }[]>();
        for (const [n, u] of billed.entries()) {
          const value = shares[n] ?? roundMoney('0');
          // One that moved to a place not held since the first read counts as gone, as elsewhere in a bill.
          if (u.locationId === null || !held.has(`${u.itemId} ${u.locationId}`)) cogs = cogs.plus(dec(value));
          else if (!dec(value).isZero()) byPlace.set(u.locationId, [...(byPlace.get(u.locationId) ?? []), { serialNo: u.serialNo, value }]);
        }
        for (const [locationId, units] of byPlace) {
          revalues.push({ itemId: a.itemId, locationId, sourceLineId: a.line.id, units,
            value: roundMoney(units.reduce((t, u) => t.plus(dec(u.value)), zero())) });
        }
        covered.set(a.line.id, dec(String(billed.filter((u) => u.locationId !== null).length)));
      }
      return { revalues, covered, cogs };
    },
  };
}
