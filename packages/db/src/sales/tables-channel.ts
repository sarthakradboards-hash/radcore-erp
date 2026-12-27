// An online store's orders (M7-02, RAD-197; ADR-013 §3, §5): one row per outside order, keyed by (channel, external id), so
// whichever event arrives first makes it. A cancel that comes before its create makes the row `cancelled`; an order
// RadCore can't take as it stands is `held` for a person (online_orders:review) with its reasons, never guessed.
import { ne, sql } from 'drizzle-orm';
import { check, date, index, integer, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, json, money, radcoreTable } from '../columns.ts';
import { files } from '../platform/tables.ts';
import { creditNotes } from './tables-credit.ts';
import { salesOrders } from './tables.ts';

export const channelOrders = radcoreTable('channel_orders', {
  id: id(), createdAt: createdMoment(),
  channel: text().notNull(),
  externalId: boundedText({ max: 40 }).notNull(),
  // The store's own name for it ("#1001") and who it's for, so the held list needs no payload.
  label: boundedText({ max: 40 }),
  customerName: boundedText({ max: 200 }),
  shopTotal: money(),
  status: text().notNull(),
  // The newest event applied, by the store's own clock (ADR-013 §3): an older or equal one is skipped.
  sourceUpdatedAt: timestamp({ withTimezone: true }).notNull(),
  orderId: uuid().unique().references(() => salesOrders.id, { onDelete: 'restrict' }),
  // The stored delivery that made it, which a release works from again.
  deliveryId: uuid(),
  holdReasons: json().notNull().default([]),
  decisionReason: boundedText({ max: 500 }),
}, (t) => [
  uniqueIndex('ux_channel_orders_external').on(t.channel, t.externalId),
  index('ix_channel_orders_status').on(t.status, t.createdAt, t.id),
  check('ck_channel_orders_channel', sql`${t.channel} in ('shopify')`),
  check('ck_channel_orders_status', sql`${t.status} in ('taken', 'held', 'rejected', 'cancelled')`),
  check('ck_channel_orders_taken', sql`${t.status} <> 'taken' or ${t.orderId} is not null`),
  check('ck_channel_orders_rejected', sql`${t.status} <> 'rejected' or ${t.decisionReason} is not null`),
]);

/** Each event a store sent for an order, and what became of it: applied, held for a person, or skipped as stale. */
export const channelOrderEvents = radcoreTable('channel_order_events', {
  id: id(), createdAt: createdMoment(),
  channelOrderId: uuid().notNull().references(() => channelOrders.id, { onDelete: 'cascade' }),
  topic: boundedText({ max: 40 }).notNull(),
  deliveryId: uuid().notNull(),
  sourceUpdatedAt: timestamp({ withTimezone: true }).notNull(),
  outcome: text().notNull(),
}, (t) => [
  index('ix_channel_order_events_order').on(t.channelOrderId, t.createdAt),
  check('ck_channel_order_events_outcome', sql`${t.outcome} in ('applied', 'held', 'stale')`),
]);

/** What the store says it was paid for an order (M7-03, RAD-201; ADR-013 §8): one row per successful transaction, kept even when
 * it comes before its order. `receiptId` is the receipt into the Shopify settlements account, made once the order has a customer;
 * `appliedAmount` is how much of it has gone against the order's invoices. */
export const channelOrderPayments = radcoreTable('channel_order_payments', {
  id: id(), createdAt: createdMoment(),
  channel: text().notNull(),
  orderExternalId: boundedText({ max: 40 }).notNull(),
  externalId: boundedText({ max: 40 }).notNull(),
  amount: money().notNull(),
  paidOn: date({ mode: 'string' }).notNull(),
  receiptId: uuid().unique(),
  appliedAmount: money().notNull().default('0'),
}, (t) => [
  uniqueIndex('ux_channel_order_payments_external').on(t.channel, t.externalId),
  index('ix_channel_order_payments_order').on(t.channel, t.orderExternalId),
  check('ck_channel_order_payments_channel', sql`${t.channel} in ('shopify')`),
  check('ck_channel_order_payments_applied', sql`${t.appliedAmount} >= 0 and ${t.appliedAmount} <= ${t.amount}`),
]);

/** A payout to the bank (M7-03, RAD-201; ADR-013 §8): the store's, from its webhook, or a card machine's, from an uploaded report; once by its id. `booked` once its journal is posted: the bank
 * debited by `net`, the fee as an expense, the settlements account credited by both; `held` when it can't be booked as it stands. */
export const channelPayouts = radcoreTable('channel_payouts', {
  id: id(), createdAt: createdMoment(),
  channel: text().notNull(),
  externalId: boundedText({ max: 40 }).notNull(),
  paidOn: date({ mode: 'string' }).notNull(),
  // Signed: a payout with a negative amount is kept held with its reason, never refused at the insert.
  net: money({ signed: true }).notNull(),
  fee: money({ signed: true }).notNull(),
  status: text().notNull(),
  entryId: uuid().unique(),
  holdReasons: json().notNull().default([]),
  /** Why a person closed a held payout (booked by hand), or undid the import that made it. */
  decisionReason: boundedText({ max: 500 }),
  /** The uploaded report that made it; null for a webhook's payout. */
  importId: uuid().references(() => settlementImports.id, { onDelete: 'restrict' }),
}, (t) => [
  // An undone payout keeps its row and its entry (the history) but frees its reference to be imported again, as the right kind.
  uniqueIndex('ux_channel_payouts_external').on(t.channel, t.externalId).where(ne(t.status, 'undone')),
  index('ix_channel_payouts_import').on(t.importId),
  check('ck_channel_payouts_channel', sql`${t.channel} in ('shopify', 'card')`),
  check('ck_channel_payouts_status', sql`${t.status} in ('booked', 'held', 'closed', 'undone')`),
  check('ck_channel_payouts_booked', sql`${t.status} = 'undone' or (${t.status} = 'booked') = (${t.entryId} is not null)`),
]);

/** A refund the store made on an order (M7-03, RAD-201; ADR-013 §8), one row per Shopify refund. It becomes a credit-note draft for
 * approval (`creditNoteId`), or is `held` with its reasons while it can't: no invoice yet, several invoices, the figures off. */
export const channelOrderRefunds = radcoreTable('channel_order_refunds', {
  id: id(), createdAt: createdMoment(),
  channel: text().notNull(),
  orderExternalId: boundedText({ max: 40 }).notNull(),
  externalId: boundedText({ max: 40 }).notNull(),
  amount: money(),
  status: text().notNull(),
  creditNoteId: uuid().unique().references(() => creditNotes.id, { onDelete: 'restrict' }),
  holdReasons: json().notNull().default([]),
  /** Why a person closed a held refund: dealt with by hand. */
  decisionReason: boundedText({ max: 500 }),
}, (t) => [
  uniqueIndex('ux_channel_order_refunds_external').on(t.channel, t.externalId),
  index('ix_channel_order_refunds_order').on(t.channel, t.orderExternalId),
  check('ck_channel_order_refunds_channel', sql`${t.channel} in ('shopify')`),
  check('ck_channel_order_refunds_status', sql`${t.status} in ('drafted', 'held', 'closed')`),
  check('ck_channel_order_refunds_drafted', sql`${t.status} <> 'drafted' or ${t.creditNoteId} is not null`),
]);

/** A settlement report a person uploaded (RAD-201): a CSV of payouts (reference, date, net, fee) read by the worker, all or nothing.
 * `source` is whose money it is, `card` (the machine's settlements) or `shopify` (the store's payouts). */
export const settlementImports = radcoreTable('settlement_imports', {
  id: id(), createdAt: createdMoment(),
  source: text().notNull(),
  fileId: uuid().notNull().references(() => files.id, { onDelete: 'restrict' }),
  status: text().notNull().default('queued'),
  booked: integer(),
  held: integer(),
  present: integer(),
  // [{ row, column, message }], at most 200, or one for the whole file on row 0.
  refusals: json(),
  /** Why a person undid the whole import. */
  undoReason: boundedText({ max: 500 }),
  /** The file's name as uploaded, for the list of imports; null on one made before it was kept. */
  filename: boundedText({ max: 255 }),
}, (t) => [
  check('ck_settlement_imports_source', sql`${t.source} in ('shopify', 'card')`),
  check('ck_settlement_imports_status', sql`${t.status} in ('queued', 'imported', 'refused', 'undone')`),
  check('ck_settlement_imports_counts', sql`(${t.status} in ('imported', 'undone')) = (${t.booked} is not null and ${t.held} is not null and ${t.present} is not null)`),
  index('ix_settlement_imports_file').on(t.fileId),
]);
