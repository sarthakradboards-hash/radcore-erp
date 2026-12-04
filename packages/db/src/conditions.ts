// Drizzle 0.45.4's `notInArray(col, [])` is `true`, a whole-table update or delete, so it's off L1's allowlist and this
// is the way to exclude a list (ADR-002 §4).
import { notInArray, type Column, type SQL } from 'drizzle-orm';

/** `col NOT IN (list)`, refusing an empty list instead of matching every row. */
export function notInNonEmpty<T>(col: Column, list: readonly T[]): SQL {
  if (list.length === 0) throw new RangeError('notInNonEmpty: the list is empty, which would match every row');
  return notInArray(col, [...list]);
}
