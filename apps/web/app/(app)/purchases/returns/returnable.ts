// What of a posted receipt's line can go back to its supplier: what was rejected on arrival, and, for a serialised item,
// its units now in the chosen rejects place, rejected or not (accepted, sold and returned, D-036). Until the place's
// units are read (`inPlace` null), only what was rejected. The server checks it all again.
import { dec } from '@radcore/lib-common';
import type { getGoodsReceipt } from '@radcore/lib-purchasing/contract';
import type { z } from 'zod';

type Line = z.output<typeof getGoodsReceipt.output>['lines'][number];

export function returnable(l: Line, inPlace: readonly { itemId: string; serialNo: string }[] | null) {
  const here = inPlace === null ? null : new Set(inPlace.filter((u) => u.itemId === l.itemId).map((u) => u.serialNo));
  // A unit already sent back is in no place, so it isn't offered again.
  const units = l.serials.filter((s) => (here === null ? s.rejected : here.has(s.serialNo)));
  const batches = l.batches.map((b) => ({ batchId: b.batchId, batchNo: b.batchNo,
    qty: l.serials.length === 0 ? b.rejected : String(units.filter((s) => s.batchNo === b.batchNo).length) }))
    .filter((b) => !dec(b.qty).isZero());
  if (batches.length === 0) return null;
  return { batches, serials: units.map((s) => s.serialNo), held: units.some((s) => !s.rejected),
    qty: batches.reduce((sum, b) => sum.plus(b.qty), dec('0')).toString() };
}
