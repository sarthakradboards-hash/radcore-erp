// The payroll module's entry (ADR-001 §5): only lib-payroll imports it (D7).
import { moduleTx } from '../module-tx.ts';
import * as pay from './tables-pay.ts';
import * as runs from './tables-runs.ts';
import * as statutory from './tables-statutory.ts';

export { notInNonEmpty } from '../conditions.ts';
export { after } from '../lists.ts';
export * from './tables-pay.ts';
export * from './tables-runs.ts';
export * from './tables-statutory.ts';

/** payroll's module transaction: `payrollTx(ctx)` reads, and writes only, payroll's own tables (ADR-002 §4). */
export const payrollTx = moduleTx({ ...pay, ...runs, ...statutory });
