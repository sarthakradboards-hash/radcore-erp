// drizzle-kit's configuration (ADR-005 §8, §10): `npx drizzle-kit generate` writes a migration from the schema, and
// `npx drizzle-kit generate --custom --name <name>` an empty one for hand-written SQL. The partitioned logs' typed
// declarations stay outside these globs, so generate leaves them alone.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  // Every file eslint.config.mjs's TABLE_FILES names, by name (tools/eslint-config.test.ts holds the two equal), and the views.
  schema: ['packages/db/src/columns.ts', 'packages/db/src/*/tables.ts', 'packages/db/src/platform/tables-sign-in.ts', 'packages/db/src/platform/tables-messages.ts', 'packages/db/src/ops/tables-tasks.ts', 'packages/db/src/ops/tables-assets.ts', 'packages/db/src/sales/tables-credit.ts',
    'packages/db/src/sales/tables-prices.ts', 'packages/db/src/sales/tables-bookings.ts', 'packages/db/src/sales/tables-quick-bills.ts', 'packages/db/src/sales/tables-couriers.ts', 'packages/db/src/sales/tables-agents.ts', 'packages/db/src/sales/tables-commissions.ts', 'packages/db/src/sales/tables-amendments.ts', 'packages/db/src/sales/tables-channel.ts', 'packages/db/src/stock/tables-channel.ts', 'packages/db/src/stock/tables-moves.ts',
    'packages/db/src/stock/tables-job-work.ts', 'packages/db/src/purchasing/tables-orders.ts', 'packages/db/src/purchasing/tables-receipts.ts',
    'packages/db/src/purchasing/tables-bills.ts', 'packages/db/src/purchasing/tables-returns.ts', 'packages/db/src/purchasing/tables-imports.ts', 'packages/db/src/purchasing/tables-credits.ts', 'packages/db/src/accounts/tables-close.ts', 'packages/db/src/accounts/tables-expenses.ts', 'packages/db/src/accounts/tables-tds.ts', 'packages/db/src/accounts/tables-transfers.ts', 'packages/db/src/accounts/tables-bank.ts', 'packages/db/src/accounts/tables-filings.ts', 'packages/db/src/accounts/tables-opening.ts', 'packages/db/src/accounts/tables-reconciliation.ts', 'packages/db/src/service/tables-setup.ts', 'packages/db/src/service/tables-catalog.ts', 'packages/db/src/service/tables-staff.ts', 'packages/db/src/service/tables-work.ts', 'packages/db/src/service/tables-estimates.ts', 'packages/db/src/service/tables-jobs.ts', 'packages/db/src/service/tables-claims.ts', 'packages/db/src/service/tables-riders.ts', 'packages/db/src/hr/tables-hiring.ts', 'packages/db/src/hr/tables-attendance.ts', 'packages/db/src/hr/tables-leave.ts', 'packages/db/src/payroll/tables-pay.ts', 'packages/db/src/payroll/tables-runs.ts', 'packages/db/src/payroll/tables-statutory.ts',
    'packages/db/views/index.ts'],
  out: 'packages/db/migrations',
  casing: 'snake_case',
  migrations: { schema: 'drizzle', table: '__drizzle_migrations' },
});
