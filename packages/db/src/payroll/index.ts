// The payroll module's entry (ADR-001 §5): only lib-payroll imports it (D7).
import { moduleTx } from '../module-tx.ts';
import * as pay from './tables-pay.ts';

export { notInNonEmpty } from '../conditions.ts';
export * from './tables-pay.ts';

/** payroll's module transaction: `payrollTx(ctx)` reads, and writes only, payroll's own tables (ADR-002 §4). */
export const payrollTx = moduleTx({ ...pay });
