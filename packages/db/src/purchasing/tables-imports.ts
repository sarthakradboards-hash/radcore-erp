// Import shipments (RAD-278, D-001 slice 3). A shipment names the goods receipts that came in it and lists what it cost to
// bring them; the split over the goods is worked out on read. SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { check, date, index, smallint, uniqueIndex, uuid, text } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, money, radcoreTable } from '../columns.ts';
import { goodsReceipts } from './tables-receipts.ts';

export const importShipments = radcoreTable('import_shipments', {
  id: id(), createdAt: createdMoment(),
  businessDate: date({ mode: 'string' }).notNull(),
  // The bill of lading or airway bill.
  reference: boundedText({ max: 60 }).notNull(),
  notes: boundedText({ max: 500 }),
}, (t) => [
  index('ix_import_shipments_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_import_shipments_created_by').on(t.createdBy),
]);

/** A goods receipt is in one shipment at most, so its freight and duty are counted once. */
export const importShipmentReceipts = radcoreTable('import_shipment_receipts', {
  id: id(),
  shipmentId: uuid().notNull().references(() => importShipments.id, { onDelete: 'cascade' }),
  receiptId: uuid().notNull().references(() => goodsReceipts.id, { onDelete: 'restrict' }),
}, (t) => [
  uniqueIndex('ux_import_shipment_receipts_receipt').on(t.receiptId),
  index('ix_import_shipment_receipts_shipment').on(t.shipmentId),
]);

/** A cost of the shipment in rupees. Freight is shared by weight, every other kind by the goods' value. */
export const importShipmentCosts = radcoreTable('import_shipment_costs', {
  id: id(),
  shipmentId: uuid().notNull().references(() => importShipments.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  kind: text().notNull(),
  amount: money().notNull(),
  note: boundedText({ max: 200 }),
}, (t) => [
  check('ck_import_shipment_costs_kind', sql`${t.kind} in ('freight', 'duty', 'insurance', 'clearing', 'other')`),
  check('ck_import_shipment_costs_positive', sql`${t.amount} > 0`),
  uniqueIndex('ux_import_shipment_costs_line').on(t.shipmentId, t.lineNo),
]);
