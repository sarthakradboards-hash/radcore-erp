// The ops module's entry (ADR-001 §5): only lib-ops imports it (D7).
import { moduleTx } from '../module-tx.ts';
import * as assetTables from './tables-assets.ts';
import * as tables from './tables-tasks.ts';

export { notInNonEmpty } from '../conditions.ts';
export * from './tables-assets.ts';
export * from './tables-tasks.ts';
export { after } from '../lists.ts';

/** ops's module transaction: `opsTx(ctx)` reads, and writes only, ops's own tables (ADR-002 §4). */
export const opsTx = moduleTx({ ...tables, ...assetTables });
