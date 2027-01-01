// The schema and the transaction opener (ADR-001 §5, ADR-002 §4). Only lib-platform imports this entry (D7); its
// runtime entry, which only the apps import (L7), is the one place a transaction opens.
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as accounts from './accounts/tables.ts';
import * as accountsClose from './accounts/tables-close.ts';
import * as accountsFilings from './accounts/tables-filings.ts';
import * as accountsOpening from './accounts/tables-opening.ts';
import * as accountsReconciliation from './accounts/tables-reconciliation.ts';
import * as crm from './crm/tables.ts';
import * as gst from './gst/tables.ts';
import * as hr from './hr/tables.ts';
import * as hrHiring from './hr/tables-hiring.ts';
import * as hrAttendance from './hr/tables-attendance.ts';
import * as hrLeave from './hr/tables-leave.ts';
import * as payrollPay from './payroll/tables-pay.ts';
import * as payrollRuns from './payroll/tables-runs.ts';
import * as payrollStatutory from './payroll/tables-statutory.ts';
import * as platform from './platform/tables.ts';
import * as platformMessages from './platform/tables-messages.ts';
import * as platformSignIn from './platform/tables-sign-in.ts';
import * as sales from './sales/tables.ts';
import * as salesCredit from './sales/tables-credit.ts';
import * as salesPrices from './sales/tables-prices.ts';
import * as salesBookings from './sales/tables-bookings.ts';
import * as salesAmendments from './sales/tables-amendments.ts';
import * as salesChannel from './sales/tables-channel.ts';
import * as stockChannel from './stock/tables-channel.ts';
import * as salesQuickBills from './sales/tables-quick-bills.ts';
import * as salesAgents from './sales/tables-agents.ts';
import * as salesCommissions from './sales/tables-commissions.ts';
import * as salesCouriers from './sales/tables-couriers.ts';
import * as purchasingBills from './purchasing/tables-bills.ts';
import * as purchasingReturns from './purchasing/tables-returns.ts';
import * as purchasingImports from './purchasing/tables-imports.ts';
import * as purchasingCredits from './purchasing/tables-credits.ts';
import * as accountsExpenses from './accounts/tables-expenses.ts';
import * as accountsTds from './accounts/tables-tds.ts';
import * as accountsTransfers from './accounts/tables-transfers.ts';
import * as accountsBank from './accounts/tables-bank.ts';
import * as purchasingOrders from './purchasing/tables-orders.ts';
import * as purchasingReceipts from './purchasing/tables-receipts.ts';
import * as stock from './stock/tables.ts';
import * as stockJobWork from './stock/tables-job-work.ts';
import * as stockMoves from './stock/tables-moves.ts';
import * as serviceJobs from './service/tables-jobs.ts';
import * as serviceClaims from './service/tables-claims.ts';
import * as serviceRiders from './service/tables-riders.ts';
import * as serviceSetup from './service/tables-setup.ts';
import * as serviceCatalog from './service/tables-catalog.ts';
import * as serviceStaff from './service/tables-staff.ts';
import * as serviceWork from './service/tables-work.ts';
import * as serviceEstimates from './service/tables-estimates.ts';
import { applyRequestContext, type RequestContext } from './request-context.ts';
import { bind, unbind, type RawTx, type Tx } from './tx.ts';

export type { Tx } from './tx.ts';
// Every table, for tools/schema.test.ts's guard and drizzle-kit's snapshots.
export * from './accounts/tables.ts';
export * from './accounts/tables-close.ts';
export * from './accounts/tables-filings.ts';
export * from './accounts/tables-opening.ts';
export * from './accounts/tables-reconciliation.ts';
export * from './crm/tables.ts';
export * from './gst/tables.ts';
export * from './hr/tables.ts';
export * from './hr/tables-hiring.ts';
export * from './hr/tables-attendance.ts';
export * from './hr/tables-leave.ts';
export * from './payroll/tables-pay.ts';
export * from './payroll/tables-runs.ts';
export * from './payroll/tables-statutory.ts';
export * from './ops/tables-tasks.ts';
export * from './ops/tables-assets.ts';
export * from './platform/tables.ts';
export * from './platform/tables-messages.ts';
export * from './platform/tables-sign-in.ts';
export * from './sales/tables.ts';
export * from './sales/tables-credit.ts';
export * from './sales/tables-prices.ts';
export * from './sales/tables-bookings.ts';
export * from './sales/tables-quick-bills.ts';
export * from './sales/tables-agents.ts';
export * from './sales/tables-commissions.ts';
export * from './sales/tables-couriers.ts';
export * from './sales/tables-amendments.ts';
export * from './sales/tables-channel.ts';
export * from './stock/tables-channel.ts';
export * from './purchasing/tables-bills.ts';
export * from './purchasing/tables-returns.ts';
export * from './purchasing/tables-imports.ts';
export * from './purchasing/tables-credits.ts';
export * from './accounts/tables-expenses.ts';
export * from './accounts/tables-tds.ts';
export * from './accounts/tables-transfers.ts';
export * from './accounts/tables-bank.ts';
export * from './purchasing/tables-orders.ts';
export * from './purchasing/tables-receipts.ts';
export * from './stock/tables.ts';
export * from './stock/tables-job-work.ts';
export * from './stock/tables-moves.ts';
export * from './service/tables-jobs.ts';
export * from './service/tables-claims.ts';
export * from './service/tables-riders.ts';
export * from './service/tables-setup.ts';
export * from './service/tables-catalog.ts';
export * from './service/tables-staff.ts';
export * from './service/tables-work.ts';
export * from './service/tables-estimates.ts';

/** Every module's tables and relations, as they land: the same files drizzle.config.ts lists. */
export const SCHEMA: Readonly<Record<string, unknown>> = Object.freeze({ ...platform, ...platformMessages, ...platformSignIn, ...accounts, ...accountsClose, ...crm, ...gst, ...hr, ...hrHiring, ...hrAttendance, ...hrLeave, ...payrollPay, ...payrollRuns, ...payrollStatutory, ...sales,
  ...salesCredit, ...salesPrices, ...salesBookings, ...salesQuickBills, ...salesCouriers, ...salesAgents, ...salesCommissions, ...salesAmendments, ...salesChannel, ...stockChannel, ...stock, ...stockMoves, ...stockJobWork, ...purchasingOrders,
  ...purchasingReceipts, ...purchasingBills, ...purchasingReturns, ...purchasingImports, ...purchasingCredits, ...accountsExpenses, ...accountsTds, ...accountsTransfers, ...accountsBank, ...accountsFilings, ...accountsOpening, ...accountsReconciliation,
  ...serviceSetup, ...serviceCatalog, ...serviceJobs, ...serviceStaff, ...serviceWork, ...serviceEstimates, ...serviceClaims, ...serviceRiders });

/** The Drizzle client lib-platform builds on its pool. */
export type Database = PgDatabase<PgQueryResultHKT, Record<string, unknown>>;

/** A contract's `tx` (ADR-002 §4). */
export type TxSpec = {
  readOnly: boolean;
  isolation: 'read committed' | 'repeatable read';
  statementTimeoutMs?: number | undefined;
};

// shortcut: a fixed ceiling for a contract's own statement timeout; make it a setting if an export ever needs more.
export const MAX_STATEMENT_TIMEOUT_MS = 300_000;

function check(spec: TxSpec): void {
  const ms = spec.statementTimeoutMs;
  // 0 would switch the timeout off (RC-080).
  if (ms !== undefined && !(Number.isInteger(ms) && ms > 0 && ms <= MAX_STATEMENT_TIMEOUT_MS)) {
    throw new TypeError(`statementTimeoutMs must be a whole number from 1 to ${MAX_STATEMENT_TIMEOUT_MS}`);
  }
  if (!spec.readOnly && spec.isolation !== 'read committed') throw new TypeError('A write is read committed');
}

/** A pool's own three timeouts, set where the pool is made (lib-platform) and read where a transaction starts. */
export const TIMEOUT_DEFAULTS = new WeakMap<object, { statementMs: number; lockMs: number; idleTxMs: number }>();

/** Runs `fn` in one transaction, its context set first, given only the opaque handle, which is dead afterwards. */
export async function openTransaction<R>(db: Database, spec: TxSpec, who: Omit<RequestContext, 'statementTimeoutMs'>,
  fn: (tx: Tx) => Promise<R>): Promise<R> {
  check(spec);
  return db.transaction(async (raw) => {
    await applyRequestContext(raw as unknown as RawTx, spec, { ...who, statementTimeoutMs: spec.statementTimeoutMs,
      defaults: TIMEOUT_DEFAULTS.get((db as { $client?: object }).$client ?? db) });
    const handle = bind(raw as unknown as RawTx);
    try {
      return await fn(handle);
    } finally {
      unbind(handle);
    }
  });
}
