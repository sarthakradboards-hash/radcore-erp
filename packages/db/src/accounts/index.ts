// The accounts module's entry (ADR-001 §5): only lib-accounts imports it (D7).
import { moduleTx } from '../module-tx.ts';
import * as expenseTables from './tables-expenses.ts';
import * as tdsTables from './tables-tds.ts';
import * as transferTables from './tables-transfers.ts';
import * as bankTables from './tables-bank.ts';
import * as closeTables from './tables-close.ts';
import * as filingTables from './tables-filings.ts';
import * as openingTables from './tables-opening.ts';
import * as reconciliationTables from './tables-reconciliation.ts';
import * as tables from './tables.ts';

export { notInNonEmpty } from '../conditions.ts';
export * from './tables.ts';
export * from './tables-expenses.ts';
export * from './tables-tds.ts';
export * from './tables-transfers.ts';
export * from './tables-bank.ts';
export * from './tables-close.ts';
export * from './tables-filings.ts';
export * from './tables-opening.ts';
export * from './tables-reconciliation.ts';
export { after, escapeLike, onDates, searchWords } from '../lists.ts';
export { setFiledLock, setPeriodLock } from '../locks.ts';

/** accounts's module transaction: `accountsTx(ctx)` reads, and writes only, accounts's own tables (ADR-002 §4). */
export const accountsTx = moduleTx({ ...tables, ...closeTables, ...expenseTables, ...transferTables, ...bankTables, ...tdsTables, ...filingTables, ...openingTables, ...reconciliationTables });
