// Goods receipts and QC (M4-02, RAD-137; ADR-008 §1, §2, §6; ADR-006 §4a, §5, §6, F2, F21). SQL zone (ADR-002 §3):
// `sql` only as a CHECK's argument. A receipt posts through lib-stock's engine, guarded by #185's generic guards.
import { sql } from 'drizzle-orm';
import { check, date, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries, parties } from '../accounts/tables.ts';
import { boundedText, createdMoment, id, json, money, postingColumns, qty, radcoreTable, unitPrice } from '../columns.ts';
import { items, locations, stockMovements } from '../stock/tables.ts';
import { purchaseOrderLines, purchaseOrders } from './tables-orders.ts';

/** A goods receipt (§6) against one placed PO: counted at the door (inward:write), split by QC into accepted and
 * rejected as it posts (inward:qc), numbered GRN. Its supplier is its PO's, kept for its batches (RC-028). Its owner is
 * its maker (`created_by`). */
export const goodsReceipts = radcoreTable('goods_receipts', {
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  orderId: uuid().notNull().references(() => purchaseOrders.id, { onDelete: 'restrict' }),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  rejectsLocationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  // The supplier's delivery challan or invoice number.
  supplierRef: boundedText({ max: 60 }),
  notes: boundedText({ max: 500 }),
  // What Goods Received Not Billed accrued, written as it posts.
  value: money(),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelledAt', posted: 'own' }),
}, (t) => [
  // Posted, it also has its value; no entry when nothing had value (free goods).
  check('ck_goods_receipts_posted', sql`(${t.status} = 'draft') = (${t.number} is null) and (${t.status} = 'draft') = (${t.value} is null)
    and (${t.status} <> 'draft' or ${t.postedEntryId} is null)`),
  check('ck_goods_receipts_places', sql`${t.locationId} <> ${t.rejectsLocationId}`),
  index('ix_goods_receipts_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_goods_receipts_order').on(t.orderId),
  index('ix_goods_receipts_party').on(t.partyId),
  index('ix_goods_receipts_location').on(t.locationId),
  index('ix_goods_receipts_rejects_location').on(t.rejectsLocationId),
  index('ix_goods_receipts_created_by').on(t.createdBy),
]);

/** A receipt's line: a draft holds only `received`. Posting writes the QC split, the PO line's rate then, each part's
 * value (exactly what its movement and GRNI carry), the movements, and `qc`: the batches and serials as inspected. */
export const goodsReceiptLines = radcoreTable('goods_receipt_lines', {
  id: id(),
  receiptId: uuid().notNull().references(() => goodsReceipts.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  orderLineId: uuid().notNull().references(() => purchaseOrderLines.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  received: qty({ line: true }).notNull(),
  accepted: qty(),
  rejected: qty(),
  rate: unitPrice(),
  acceptedValue: money(),
  rejectedValue: money(),
  rejectReason: boundedText({ max: 300 }),
  acceptedMovementId: uuid().references(() => stockMovements.id, { onDelete: 'restrict' }),
  rejectedMovementId: uuid().references(() => stockMovements.id, { onDelete: 'restrict' }),
  qc: json(),
}, (t) => [
  check('ck_goods_receipt_lines_qc', sql`num_nulls(${t.accepted}, ${t.rejected}, ${t.rate}, ${t.acceptedValue}, ${t.rejectedValue}, ${t.qc}) in (0, 6)
    and (${t.accepted} is null or ${t.accepted} + ${t.rejected} = ${t.received})
    and (${t.accepted} is null or (${t.accepted} > 0) = (${t.acceptedMovementId} is not null))
    and (${t.rejected} is null or (${t.rejected} > 0) = (${t.rejectedMovementId} is not null))
    and (coalesce(${t.rejected}, 0) = 0 or ${t.rejectReason} is not null)`),
  uniqueIndex('ux_goods_receipt_lines_line').on(t.receiptId, t.lineNo),
  index('ix_goods_receipt_lines_order_line').on(t.orderLineId),
  index('ix_goods_receipt_lines_item').on(t.itemId),
  index('ix_goods_receipt_lines_accepted_movement').on(t.acceptedMovementId),
  index('ix_goods_receipt_lines_rejected_movement').on(t.rejectedMovementId),
]);
