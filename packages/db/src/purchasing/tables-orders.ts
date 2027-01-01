// Purchase orders (M4-01, RAD-136; ADR-008 §1, §2, §5). A PO posts nothing, so no ledger guard: its service moves it
// (draft → placed, numbered PO → closed, when received or closed short with a reason; cancelled while nothing has come
// in), and these CHECKs hold the values.
import { sql } from 'drizzle-orm';
import { check, date, index, smallint, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { parties } from '../accounts/tables.ts';
import { boundedText, createdMoment, frozenLine, frozenTotals, fxRate, id, money, qty, radcoreTable, textColumns, unitPrice } from '../columns.ts';
import { roles } from '../platform/tables.ts';
import { items } from '../stock/tables.ts';

/** The CHECKs a text row holds: its kind, its length by kind (a section's 100, a note's 500) and its place (RAD-228). */
const textChecks = (table: string, t: { afterLine: AnyPgColumn; seq: AnyPgColumn; kind: AnyPgColumn; text: AnyPgColumn }) => [
  check(`ck_${table}_kind`, sql`${t.kind} in ('section', 'note') and char_length(${t.text}) between 1 and case ${t.kind} when 'section' then 100 else 500 end`),
  check(`ck_${table}_place`, sql`${t.afterLine} >= 0 and ${t.seq} >= 0`),
];
/** A purchase order (ADR-008 §5). `approved_total` is what an approval was given for, outside the version it hashed: a
 * change raising the total past it is refused. Its owner is its maker (`created_by`). */
export const purchaseOrders = radcoreTable('purchase_orders', {
  id: id(), createdAt: createdMoment(),
  number: text().unique(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  expectedBy: date({ mode: 'string' }),
  status: text().notNull().default('draft'),
  notes: boundedText({ max: 500 }),
  closeReason: boundedText({ max: 500 }),
  approvedTotal: money(),
  // An overseas supplier's order (D-001): its currency, and the rupees one unit of it is. Null is a rupee order.
  currency: text(),
  fxRate: fxRate(),
  ...frozenTotals(),
}, (t) => [
  check('ck_purchase_orders_currency', sql`num_nulls(${t.currency}, ${t.fxRate}) in (0, 2) and ${t.currency} ~ '^[A-Z]{3}$'`),
  // A cancelled one keeps what it had.
  check('ck_purchase_orders_frozen', sql`num_nulls(${t.placeOfSupply}, ${t.taxable}, ${t.cgst}, ${t.sgst}, ${t.igst}, ${t.roundOff}, ${t.total}) in (0, 7)
    and case ${t.status} when 'draft' then ${t.total} is null when 'cancelled' then true else ${t.total} is not null end and coalesce(${t.placeOfSupply}, '00') ~ '^[0-9]{2}$'`),
  check('ck_purchase_orders_identity', sql`${t.total} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst} + ${t.roundOff}
    and abs(${t.roundOff}) < 1 and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  // lib-common's PURCHASE_ORDER_STATUSES, written out (L1); tools/purchase-orders.test.ts holds them equal.
  check('ck_purchase_orders_status', sql`${t.status} in ('draft', 'placed', 'closed', 'cancelled')`),
  check('ck_purchase_orders_number', sql`case ${t.status} when 'draft' then ${t.number} is null when 'cancelled' then true
    else ${t.number} is not null end`),
  check('ck_purchase_orders_reason', sql`${t.closeReason} is null or ${t.status} in ('closed', 'cancelled')`),
  check('ck_purchase_orders_cancel_reason', sql`${t.status} <> 'cancelled' or ${t.closeReason} is not null`),
  check('ck_purchase_orders_expected', sql`${t.expectedBy} is null or ${t.expectedBy} >= ${t.businessDate}`),
  index('ix_purchase_orders_party').on(t.partyId),
  index('ix_purchase_orders_date').on(t.businessDate, t.createdAt, t.id),
]);

/** A PO's sections and notes (RAD-228): like its lines, changed only through its service. */
export const purchaseOrderTexts = radcoreTable('purchase_order_texts', {
  ...textColumns(),
  orderId: uuid().notNull().references((): AnyPgColumn => purchaseOrders.id, { onDelete: 'cascade' }),
}, (t) => [...textChecks('purchase_order_texts', t), uniqueIndex('ux_purchase_order_texts_place').on(t.orderId, t.afterLine, t.seq)]);

/** A PO's line: its rate is before tax (ADR-008 §5). */
export const purchaseOrderLines = radcoreTable('purchase_order_lines', {
  id: id(),
  orderId: uuid().notNull().references((): AnyPgColumn => purchaseOrders.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  // In rupees, whatever the order's currency; foreign_rate is it as ordered, in that currency (D-001).
  rate: unitPrice().notNull(),
  foreignRate: unitPrice(),
  ...frozenLine(),
}, (t) => [
  check('ck_purchase_order_lines_frozen', sql`num_nulls(${t.gstRate}, ${t.gstRateSource}, ${t.taxable}, ${t.cgst}, ${t.sgst}, ${t.igst},
    ${t.lineTotal}) in (0, 7)`),
  check('ck_purchase_order_lines_identity', sql`${t.lineTotal} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst}
    and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  uniqueIndex('ux_purchase_order_lines_line').on(t.orderId, t.lineNo),
  index('ix_purchase_order_lines_item').on(t.itemId),
]);

/** A role's PO limit (ADR-008 §5): the most a PO's total with GST may be to place it without approval. No row:
 * purchasing.order_limit_default (0, so every PO is approved: Sarthak, 22 Nov). */
export const purchaseOrderLimits = radcoreTable('purchase_order_limits', {
  role: text().primaryKey().references(() => roles.key, { onDelete: 'cascade' }),
  maxTotal: money().notNull(),
});
