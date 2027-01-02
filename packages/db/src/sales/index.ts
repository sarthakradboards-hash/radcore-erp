// The sales module's entry (ADR-001 §5): only lib-sales imports it (D7).
import { moduleTx } from '../module-tx.ts';
import * as bookingTables from './tables-bookings.ts';
import * as creditTables from './tables-credit.ts';
import * as priceTables from './tables-prices.ts';
import * as amendmentTables from './tables-amendments.ts';
import * as quickBillTables from './tables-quick-bills.ts';
import * as channelTables from './tables-channel.ts';
import * as agentTables from './tables-agents.ts';
import * as commissionTables from './tables-commissions.ts';
import * as courierTables from './tables-couriers.ts';
import * as tables from './tables.ts';

export { notInNonEmpty } from '../conditions.ts';
export * from './tables.ts';
export * from './tables-credit.ts';
export * from './tables-prices.ts';
export * from './tables-bookings.ts';
export * from './tables-quick-bills.ts';
export * from './tables-amendments.ts';
export * from './tables-channel.ts';
export * from './tables-agents.ts';
export * from './tables-commissions.ts';
export * from './tables-couriers.ts';
export { after, onDates, searchWords } from '../lists.ts';

/** sales's module transaction: `salesTx(ctx)` reads, and writes only, sales's own tables (ADR-002 §4). */
export const salesTx = moduleTx({ ...tables, ...creditTables, ...priceTables, ...bookingTables, ...quickBillTables, ...amendmentTables, ...channelTables, ...courierTables, ...agentTables, ...commissionTables });
