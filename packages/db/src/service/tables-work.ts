// lib-service's work on a job (ADR-011 §2, §6, §11; W4 RAD-183): its checklist ticks, the parts picked at diagnosis
// and the diagnosis itself. SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, index, primaryKey, smallint, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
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

/** A spare part the technician picked at diagnosis, from the catalog only. W6 fits it. */
export const jobParts = radcoreTable('job_parts', {
  id: id(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  itemId: uuid().notNull().references(() => serviceParts.itemId, { onDelete: 'restrict' }),
  quantity: smallint().notNull(),
}, (t) => [
  uniqueIndex('ux_job_parts_job_item').on(t.jobId, t.itemId),
  index('ix_job_parts_item').on(t.itemId),
  check('ck_job_parts_quantity', sql`${t.quantity} between 1 and 99`),
]);

/** A job's diagnosis: its note, stamped when submitted (the row's createdAt). One per job. */
export const jobDiagnoses = radcoreTable('job_diagnoses', {
  jobId: uuid().primaryKey().references(() => jobs.id, { onDelete: 'cascade' }),
  note: boundedText({ max: 2000 }).notNull(),
});
