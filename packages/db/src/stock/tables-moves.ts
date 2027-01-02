// lib-stock's transfers, counts and adjustments (M4-06, RAD-141; ADR-008 §1, §2, §9, §10, §14; ADR-006 §6, F13, F14,
// F21). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument. Each posts through lib-stock's engine, guarded by
// #185's guard_posted_document and guard_document_line, attached in its migration.
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { accounts, journalEntries } from '../accounts/tables.ts';
import { boundedText, createdMoment, id, json, money, postingColumns, qty, radcoreTable } from '../columns.ts';
import { batches, items, locations } from './tables.ts';

// Its stock entry is none when nothing it posts has value (a move between batches alone, F21).
const posting = () => ({
  status: text().notNull().default('draft'),
  number: text().unique(),
  businessDate: date({ mode: 'string' }).notNull(),
  reason: boundedText({ max: 500 }).notNull(),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelledAt' }),
});

/** A transfer between locations (§9, F13): posted at once. A draft is one left from when a franchisee
 * transfer waited for approval. One Stock in Hand line per location. */
export const stockTransfers = radcoreTable('stock_transfers', {
  id: id(), createdAt: createdMoment(),
  fromId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  toId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  // A re-inspection (ADR-008 §9, the architect on RAD-137): rejects back to a sellable place under inward:qc.
  requalified: boolean().notNull().default(false),
  condition: text(),
  ...posting(),
}, (t) => [
  check('ck_stock_transfers_requalified', sql`${t.requalified} = (${t.condition} is not null) and coalesce(${t.condition}, 'new') in ('new', 'used')`),
  check('ck_stock_transfers_places', sql`${t.fromId} <> ${t.toId}`),
  index('ix_stock_transfers_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_stock_transfers_from').on(t.fromId),
  index('ix_stock_transfers_to').on(t.toId),
  index('ix_stock_transfers_created_by').on(t.createdBy),
]);

export const stockTransferLines = radcoreTable('stock_transfer_lines', {
  id: id(),
  transferId: uuid().notNull().references(() => stockTransfers.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  picks: json().notNull(),
  value: money(),
}, (t) => [
  uniqueIndex('ux_stock_transfer_lines_line').on(t.transferId, t.lineNo),
  index('ix_stock_transfer_lines_item').on(t.itemId),
]);

/** A count at a location as at `counted_at` (§10, RC-123): posted, each line has the book quantity then, the difference
 * and its value. Only someone other than its counter approves it (stock:approve), which posts (F14, F21). */
export const stockCounts = radcoreTable('stock_counts', {
  id: id(), createdAt: createdMoment(),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  countedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
  ...posting(),
}, (t) => [
  index('ix_stock_counts_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_stock_counts_location').on(t.locationId),
  index('ix_stock_counts_created_by').on(t.createdBy),
]);

/** One line per item and batch (null: "batch unknown"), RC-123: the service sums lines named twice. */
export const stockCountLines = radcoreTable('stock_count_lines', {
  id: id(),
  countId: uuid().notNull().references(() => stockCounts.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  batchId: uuid().references(() => batches.id, { onDelete: 'restrict' }),
  found: qty().notNull(),
  serials: json().notNull(),
  book: qty({ signed: true }),
  difference: qty({ signed: true }),
  value: money({ signed: true }),
}, (t) => [
  unique('ux_stock_count_lines_item_batch').on(t.countId, t.itemId, t.batchId).nullsNotDistinct(),
  uniqueIndex('ux_stock_count_lines_line').on(t.countId, t.lineNo),
  index('ix_stock_count_lines_item').on(t.itemId),
  index('ix_stock_count_lines_batch').on(t.batchId),
  check('ck_stock_count_lines_posted', sql`num_nulls(${t.book}, ${t.difference}, ${t.value}) in (0, 3)`),
]);

/** A one-off adjustment (§10): goods damaged or lost (`out`), or found (`in`); posted on someone else's approval (F14). */
export const stockAdjustments = radcoreTable('stock_adjustments', {
  id: id(), createdAt: createdMoment(),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  ...posting(),
}, (t) => [
  index('ix_stock_adjustments_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_stock_adjustments_location').on(t.locationId),
  index('ix_stock_adjustments_created_by').on(t.createdBy),
]);

export const stockAdjustmentLines = radcoreTable('stock_adjustment_lines', {
  id: id(),
  adjustmentId: uuid().notNull().references(() => stockAdjustments.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  direction: text().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  picks: json().notNull(),
  condition: text(),
  value: money(),
}, (t) => [
  check('ck_stock_adjustment_lines_direction', sql`${t.direction} in ('in', 'out')`),
  check('ck_stock_adjustment_lines_condition', sql`${t.condition} is null or ${t.direction} = 'in'`),
  uniqueIndex('ux_stock_adjustment_lines_line').on(t.adjustmentId, t.lineNo),
  index('ix_stock_adjustment_lines_item').on(t.itemId),
]);

/** Opening balances (M5-16, RAD-162; ADR-009 §14): a Vyapar import step's result, `stock` (step 3) or `balances`
 * (step 4). A second person's approval posts it (RC-038, GL-056), numbered from `accounts.opening` (OB) and dated the
 * day before the cut-over; a rejection ends it, and the import can run again. The lines are what the file said. */
export const openingBalances = radcoreTable('opening_balances', {
  id: id(), createdAt: createdMoment(),
  kind: text().notNull(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  businessDate: date({ mode: 'string' }).notNull(),
  postedEntryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
  decidedAt: timestamp({ withTimezone: true }),
  decidedBy: text(),
  rejectReason: boundedText({ max: 500 }),
}, (t) => [
  check('ck_opening_balances_kind', sql`${t.kind} in ('stock', 'balances')`),
  check('ck_opening_balances_status', sql`${t.status} in ('draft', 'posted', 'rejected')`),
  check('ck_opening_balances_posted', sql`(${t.status} = 'posted') = (${t.number} is not null) and (${t.status} = 'posted' or ${t.postedEntryId} is null)`),
  check('ck_opening_balances_decided', sql`(${t.status} = 'draft') = (${t.decidedAt} is null) and (${t.status} = 'rejected') = (${t.rejectReason} is not null)`),
  index('ix_opening_balances_created').on(t.createdAt, t.id),
  index('ix_opening_balances_kind').on(t.kind, t.status),
  index('ix_opening_balances_created_by').on(t.createdBy),
  index('ix_opening_balances_posted_entry').on(t.postedEntryId),
]);

/** An opening stock line, at its agreed value (CA-27). */
export const openingBalanceLines = radcoreTable('opening_balance_lines', {
  id: id(),
  openingId: uuid().notNull().references(() => openingBalances.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  value: money().notNull(),
  // [{ serialNo, chassisNo }] for a serialised item, else [].
  units: json().notNull(),
  unitlessLocationId: uuid().generatedAlwaysAs(sql`case when jsonb_array_length(units) = 0 then location_id end`),
}, (t) => [
  check('ck_opening_balance_lines_line_no', sql`${t.lineNo} > 0`),
  uniqueIndex('ux_opening_balance_lines_line').on(t.openingId, t.lineNo),
  // One row per place without serial numbers; serialised rows repeat, one per price (D-105).
  uniqueIndex('ux_opening_balance_lines_place').on(t.openingId, t.itemId, t.unitlessLocationId),
  index('ix_opening_balance_lines_item').on(t.itemId),
  index('ix_opening_balance_lines_location').on(t.locationId),
]);

/** An account-balances line (step 4); Opening Balance Equity takes the document's difference when it posts. */
export const openingBalanceAccounts = radcoreTable('opening_balance_accounts', {
  id: id(),
  openingId: uuid().notNull().references(() => openingBalances.id, { onDelete: 'cascade' }),
  lineNo: integer().notNull(),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  debit: money().notNull(),
  credit: money().notNull(),
}, (t) => [
  check('ck_opening_balance_accounts_line_no', sql`${t.lineNo} > 0`),
  check('ck_opening_balance_accounts_side', sql`(${t.debit} > 0) <> (${t.credit} > 0)`),
  uniqueIndex('ux_opening_balance_accounts_line').on(t.openingId, t.lineNo),
  uniqueIndex('ux_opening_balance_accounts_account').on(t.openingId, t.accountId),
  index('ix_opening_balance_accounts_account').on(t.accountId),
]);
