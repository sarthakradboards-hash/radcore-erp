// What a posting's lines write beside their movements (ADR-006 §4, §5): a unit coming in, and the engine's own
// revaluation entry. Beside stock.ts, which posts them.
import type { JournalLine } from '@radcore/lib-accounts';
import { dec, roundMoney, type Money } from '@radcore/lib-common';
import { AppError } from '@radcore/lib-platform';
import type { UnitEventRow, UnitOnLine } from './units.ts';

/** A batch number as the database keys it (`batch_key`): upper case, without spaces or hyphens (§4a). */
export const batchKey = (batchNo: string): string => batchNo.toUpperCase().replace(/[\s-]/g, '');

// A unit coming in (§5): `received` names the batch it came in, one of its line's (the only one, unless it says which)
// with its chassis number and QC condition; a unit coming back keeps the batch it first came in.
export function unitIn(line: { readonly itemId: string; readonly unitEvent?: UnitEventRow['kind']; readonly batches: readonly ({ batchId: string | null } | { batchNo: string | null })[] }, u: UnitOnLine, inMovementId: string, rows: readonly { batchId: string | null }[]): UnitEventRow {
  const kind = line.unitEvent ?? 'received';
  const event: UnitEventRow = { itemId: line.itemId, serialNo: u.serialNo, kind, inMovementId,
    ...(u.condition === undefined ? {} : { condition: u.condition }), ...(u.chassisNo == null ? {} : { chassisNo: u.chassisNo }) };
  if (kind !== 'received') return event;
  const named = u.batchNo;
  const at = named === undefined ? (line.batches.length === 1 ? 0 : -1)
    : line.batches.findIndex((b) => 'batchNo' in b
      && (b.batchNo === null || named === null ? b.batchNo === named : batchKey(b.batchNo) === batchKey(named)));
  if (at < 0) {
    throw new AppError('unit_batch', 'Say which of the line’s batches each unit came in',
      [{ path: ['units'], code: 'batch', message: `${u.serialNo}: name one of the line’s batches` }]);
  }
  return { ...event, batchId: rows[at]?.batchId ?? null };
}

// A revaluation down is Dr Cost of Goods Sold, Cr Stock in Hand; up, the other way round (ADR-006 §4, F15).
export function revaluationLines(m: { readonly itemId: string; readonly locationId: string; readonly value: Money }): JournalLine[] {
  const amount = roundMoney(dec(m.value).abs());
  const stock = { account: { system: 'stock' }, itemId: m.itemId, locationId: m.locationId };
  const cogs = { account: { system: 'cogs' } };
  return dec(m.value).isNegative() ? [{ ...cogs, debit: amount }, { ...stock, credit: amount }]
    : [{ ...stock, debit: amount }, { ...cogs, credit: amount }];
}
