// The service module's entry (ADR-001 §5): only lib-service imports it (D7).
import { moduleTx } from '../module-tx.ts';
import * as catalog from './tables-catalog.ts';
import * as jobs from './tables-jobs.ts';
import * as setup from './tables-setup.ts';
import * as staff from './tables-staff.ts';
import * as work from './tables-work.ts';
import * as estimatesTables from './tables-estimates.ts';
import * as claimTables from './tables-claims.ts';
import * as riders from './tables-riders.ts';

export { notInNonEmpty } from '../conditions.ts';
export { after, onIndiaDays, searchWords } from '../lists.ts';
export * from './tables-catalog.ts';
export * from './tables-jobs.ts';
export * from './tables-setup.ts';
export * from './tables-staff.ts';
export * from './tables-work.ts';
export * from './tables-estimates.ts';
export * from './tables-claims.ts';
export * from './tables-riders.ts';

/** service's module transaction: `serviceTx(ctx)` reads, and writes only, service's own tables (ADR-002 §4). */
export const serviceTx = moduleTx({ ...setup, ...catalog, ...jobs, ...staff, ...work, ...estimatesTables, ...claimTables, ...riders });
