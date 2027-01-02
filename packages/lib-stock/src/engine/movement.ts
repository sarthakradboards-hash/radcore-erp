// Writing one stock movement with its batches. Taking more out of a chosen batch than it holds at the place, refused by name (RAD-250) before the database's commit check
// (RA007), which stays the last guard. Read under the position lock the posting already holds (ADR-006 §4a), so of two
// saves drawing on one batch the second reads what the first left.
import { batches, items, stockMovementBatches, stockMovements, stockTx } from '@radcore/db/stock';
import { asQuantity, dec } from '@radcore/lib-common';
import { AppError, insertOne, type Ctx } from '@radcore/lib-platform';
import { and, eq, inArray, sum } from 'drizzle-orm';

async function refuseShortBatch(ctx: Ctx, m: { itemId: string; locationId: string },
  rows: readonly { batchId: string | null; qty: string }[], refusal: string): Promise<void> {
  const named = rows.flatMap((r) => (r.batchId === null ? [] : [{ batchId: r.batchId, qty: r.qty }]));
  if (named.length === 0) return;
  const tx = stockTx(ctx);
  const held = await tx.select({ batchId: stockMovementBatches.batchId, direction: stockMovements.direction, qty: sum(stockMovementBatches.qty) })
    .from(stockMovementBatches).innerJoin(stockMovements, eq(stockMovements.id, stockMovementBatches.movementId))
    .where(and(eq(stockMovements.itemId, m.itemId), eq(stockMovements.locationId, m.locationId),
      inArray(stockMovementBatches.batchId, named.map((r) => r.batchId))))
    .groupBy(stockMovementBatches.batchId, stockMovements.direction);
  for (const r of named) {
    const on = held.filter((h) => h.batchId === r.batchId)
      .reduce((s, h) => (h.direction === 'in' ? s.plus(dec(h.qty ?? '0')) : s.minus(dec(h.qty ?? '0'))), dec('0'));
    if (on.gte(dec(r.qty))) continue;
    const [b] = await tx.select({ batchNo: batches.batchNo, name: items.name }).from(batches)
      .innerJoin(items, eq(items.id, batches.itemId)).where(and(eq(batches.id, r.batchId), eq(batches.itemId, m.itemId)));
    if (b === undefined) continue; // not this item's batch: the insert's foreign key refuses it
    throw new AppError('batch_short', refusal,
      [{ path: ['batches'], code: 'short', message: `Batch ${b.batchNo} of ${b.name} holds only ${asQuantity(on)} there` }]);
  }
}

/** A movement and its batches, written; answers its id. `refusal` is what a short batch says to the person: a
 * cancellation passes its own, since it has no batch to change. */
export async function insertMovement(ctx: Ctx, m: typeof stockMovements.$inferInsert, rows: readonly { batchId: string | null; qty: string }[],
  refusal = 'Pick another batch or a smaller quantity') {
  if (m.direction === 'out') await refuseShortBatch(ctx, m, rows, refusal);
  const tx = stockTx(ctx);
  const { id } = await insertOne(tx.insert(stockMovements).values(m).returning({ id: stockMovements.id }));
  if (rows.length > 0) await tx.insert(stockMovementBatches).values(rows.map((b) => ({ movementId: id, itemId: m.itemId, batchId: b.batchId, qty: b.qty })));
  return id;
}
