// A posted delivery line's picks are never rewritten: its applied serial swaps (D-068) are laid over them on read. Every
// reader of a posted line's picks goes through here.
import { salesTx, unitSwaps } from '@radcore/db/sales';
import { dec, formatDate, type Quantity, roundQty } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { serialKey } from '@radcore/lib-stock';
import { and, asc, inArray, isNotNull } from 'drizzle-orm';

/** A delivery line's batches and serials. */
export type Picks = { batches: { batchId: string | null; qty: Quantity }[]; serials: string[] };

/** One unit out of the picks and one in, its batch with it. */
function swapPicks(picks: Picks, s: { serialOut: string; serialIn: string; batchOutId: string | null; batchInId: string | null }): Picks {
  const batches = picks.batches.map((b) => ({ ...b }));
  const move = (batchId: string | null, by: 1 | -1) => {
    const at = batches.find((b) => b.batchId === batchId);
    if (at === undefined) batches.push({ batchId, qty: roundQty(String(by), 3) });
    else at.qty = roundQty(dec(at.qty).plus(by), 3);
  };
  move(s.batchOutId, -1);
  move(s.batchInId, 1);
  return { batches: batches.filter((b) => dec(b.qty).gt(0)),
    serials: picks.serials.map((x) => (serialKey(x) === serialKey(s.serialOut) ? s.serialIn : x)) };
}

/** The applied swaps of these delivery lines, oldest first. */
export const swapsOf = async (ctx: Ctx, deliveryLineIds: readonly string[]) => (deliveryLineIds.length === 0 ? []
  : salesTx(ctx).select().from(unitSwaps).where(and(inArray(unitSwaps.deliveryLineId, [...deliveryLineIds]), isNotNull(unitSwaps.appliedAt)))
    .orderBy(asc(unitSwaps.appliedAt), asc(unitSwaps.id)));

/** The delivery lines with their picks as they now stand. */
export async function swapped<T extends { id: string; picks: unknown }>(ctx: Ctx, lines: readonly T[]): Promise<T[]> {
  const swaps = await swapsOf(ctx, lines.map((l) => l.id));
  return lines.map((l) => ({ ...l, picks: swaps.filter((s) => s.deliveryLineId === l.id)
    .reduce((p, s) => swapPicks(p, s), l.picks as Picks) }));
}

/** What a printout says under a corrected unit, by `deliveryLineId:serialKey` of the unit now on the line. */
export async function correctionNotes(ctx: Ctx, deliveryLineIds: readonly string[]): Promise<Map<string, string>> {
  return new Map((await swapsOf(ctx, deliveryLineIds)).map((s) => [`${s.deliveryLineId}:${serialKey(s.serialIn)}`,
    `Serial corrected from ${s.serialOut} on ${formatDate(s.appliedOn ?? '')}`]));
}
