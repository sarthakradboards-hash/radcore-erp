// lib-service's work on a job (ADR-011 §2, §6, §11; W4 RAD-183): its checklist ticks, the parts picked at diagnosis
// and the diagnosis itself. SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { isNull, sql } from 'drizzle-orm';
import { boolean, check, date, index, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { deliveries, invoices, salesOrders } from '../sales/tables.ts';
import { stockTransfers } from '../stock/tables-moves.ts';
import { serviceParts } from './tables-catalog.ts';
import { jobs } from './tables-jobs.ts';
import { productTypes } from './tables-setup.ts';

/** A checklist line ticked OK or not OK, by the line's text (ADR-011 §2), so reordering the checklist moves no tick and a
 * renamed line starts unticked. Kept per type, so a job whose type changes and changes back shows what was ticked. */
export const jobChecks = radcoreTable('job_checks', {
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  productTypeId: uuid().notNull().references(() => productTypes.id, { onDelete: 'restrict' }),
  text: boundedText({ max: 60 }).notNull(),
  ok: boolean().notNull(),
}, (t) => [
  index('ix_job_checks_product_type').on(t.productTypeId),
  primaryKey({ columns: [t.jobId, t.productTypeId, t.text] }),
]);

/** A spare part the technician picked at diagnosis, from the catalog only. Fitting it (W6 RAD-185) issues it from stock through
 * the transfer named here, and a fitted part is never deleted (RC-064). */
export const jobParts = radcoreTable('job_parts', {
  id: id(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  itemId: uuid().notNull().references(() => serviceParts.itemId, { onDelete: 'restrict' }),
  quantity: smallint().notNull(),
  transferId: uuid().references(() => stockTransfers.id, { onDelete: 'restrict' }),
}, (t) => [
  uniqueIndex('ux_job_parts_job_item').on(t.jobId, t.itemId),
  index('ix_job_parts_item').on(t.itemId),
  index('ix_job_parts_transfer').on(t.transferId),
  check('ck_job_parts_quantity', sql`${t.quantity} between 1 and 99`),
]);

/** The bill a job's hand-back made (ADR-011 §6): its order, delivery and invoice, one row per invoice, so "Bill again" adds one. The
 * newest is the job's current bill. */
export const jobBills = radcoreTable('job_bills', {
  id: id(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  orderId: uuid().notNull().references(() => salesOrders.id, { onDelete: 'restrict' }),
  deliveryId: uuid().notNull().references(() => deliveries.id, { onDelete: 'restrict' }),
  invoiceId: uuid().notNull().unique().references(() => invoices.id, { onDelete: 'restrict' }),
}, (t) => [
  index('ix_job_bills_job').on(t.jobId),
  index('ix_job_bills_order').on(t.orderId),
  index('ix_job_bills_delivery').on(t.deliveryId),
]);

/** A part ordered for a job, with the date it is expected (ADR-011 §2, §11; W6 RAD-185): `on_order` until it is received or
 * cancelled. A job is in `parts` while any is on order. */
export const partWaits = radcoreTable('part_waits', {
  id: id(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  itemId: uuid().notNull().references(() => serviceParts.itemId, { onDelete: 'restrict' }),
  quantity: smallint().notNull(),
  expectedOn: date({ mode: 'string' }),
  status: text().notNull().default('on_order'),
  closedAt: timestamp({ withTimezone: true }),
}, (t) => [
  index('ix_part_waits_job').on(t.jobId),
  index('ix_part_waits_item').on(t.itemId),
  index('ix_part_waits_open').on(t.expectedOn).where(isNull(t.closedAt)),
  check('ck_part_waits_quantity', sql`${t.quantity} between 1 and 99`),
  check('ck_part_waits_status', sql`${t.status} in ('on_order', 'received', 'cancelled')`),
  check('ck_part_waits_closed', sql`(${t.status} = 'on_order') = (${t.closedAt} is null)`),
]);

/** A job's diagnosis: its note, stamped when submitted (the row's createdAt). One per job. */
export const jobDiagnoses = radcoreTable('job_diagnoses', {
  jobId: uuid().primaryKey().references(() => jobs.id, { onDelete: 'cascade' }),
  note: boundedText({ max: 2000 }).notNull(),
});
