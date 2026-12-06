// lib-service's job cards (ADR-011 §2 to §4, §11; W1 RAD-180): the job, its history, its photos and its signatures.
// SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { parties } from '../accounts/tables.ts';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { files } from '../platform/tables.ts';
import { deliveries, salesOrders } from '../sales/tables.ts';
import { items, units } from '../stock/tables.ts';
import { productTypes } from './tables-setup.ts';

/** A job card. Numbered when received (`service.job`, drawn last); a counter form (W2) has neither number nor party
 * until then. The device is a model we service, or a model typed for a brand we don't sell, and its serial. */
export const jobs = radcoreTable('jobs', {
  id: id(),
  number: text().unique(),
  status: text().notNull(),
  partyId: uuid().references(() => parties.id, { onDelete: 'restrict' }),
  itemId: uuid().references(() => items.id, { onDelete: 'restrict' }),
  modelText: boundedText({ max: 120 }),
  // The model's product type, or the one chosen at intake for a model without one (W11) or a typed one; W3's round
  // robin assigns by it.
  productTypeId: uuid().references(() => productTypes.id, { onDelete: 'restrict' }),
  serialNo: boundedText({ max: 60 }),
  // One of ours, when the serial is: the job names it, and its sale date works out the warranty (unit_sales).
  unitId: uuid().references(() => units.id, { onDelete: 'restrict' }),
  colour: boundedText({ max: 40 }),
  issue: boundedText({ max: 1000 }).notNull(),
  note: boundedText({ max: 1000 }),
  itemsLeft: text().array().notNull().default(sql`'{}'::text[]`),
  warranty: text().notNull(),
  // The sale date the warranty was worked out from, as it stood at intake; null for a device we didn't sell.
  soldOn: date({ mode: 'string' }),
  // Why the warranty differs from the worked-out answer (jobs:warranty, ADR-011 §4).
  warrantyReason: boundedText({ max: 500 }),
  // The record owner of jobs:read and jobs:work (E7), as a principal id (user:…): a technician sees only theirs. From W3.
  technicianId: text(),
  // When the technician said "Got it" to the new-job alarm; null again on each assignment, so it rings for the new one (W3).
  technicianSeenAt: timestamp({ withTimezone: true }),
  // Set at `ready` (ADR-011 §2): repaired, or not (its reason on the job_events row).
  outcome: text(),
  // The order and delivery of the hand-back bill (ADR-011 §6), set once; Bill again invoices the same delivery.
  orderId: uuid().unique().references(() => salesOrders.id, { onDelete: 'restrict' }),
  deliveryId: uuid().unique().references(() => deliveries.id, { onDelete: 'restrict' }),
}, (t) => [
  index('ix_jobs_status').on(t.status, t.createdAt),
  index('ix_jobs_party').on(t.partyId),
  index('ix_jobs_item').on(t.itemId),
  index('ix_jobs_product_type').on(t.productTypeId),
  index('ix_jobs_unit').on(t.unitId),
  index('ix_jobs_technician').on(t.technicianId),
  // lib-common's JOB_STATUSES, written out because L1 allows only a plain `sql` here.
  check('ck_jobs_status', sql`${t.status} in ('at_counter', 'diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready', 'handed_back',
    'returned', 'cancelled')`),
  // Received is numbered too, by the service, last in its save (ADR-006 §1), so the CHECK can't hold it at the insert.
  check('ck_jobs_received', sql`${t.status} = 'at_counter' or ${t.partyId} is not null`),
  check('ck_jobs_model', sql`${t.itemId} is not null or ${t.modelText} is not null`),
  // Only a counter form may lack a product type (the architect on RAD-180).
  check('ck_jobs_product_type', sql`${t.status} = 'at_counter' or ${t.productTypeId} is not null`),
  check('ck_jobs_warranty', sql`${t.warranty} in ('warranty', 'out_of_warranty', 'non_warranty')`),
  // Outcome is set at ready and stays through handed back and returned (ADR-011 §2).
  check('ck_jobs_outcome', sql`(${t.outcome} is not null) = (${t.status} in ('ready', 'handed_back', 'returned'))
    and (${t.outcome} is null or ${t.outcome} in ('repaired', 'not_repaired'))`),
  check('ck_jobs_items_left', sql`${t.itemsLeft} <@ array['bag', 'box', 'remote', 'charger', 'other']::text[]`),
]);

/** A counter form's customer (ADR-011 §7, W2): one row per `at_counter` job, deleted when it is received (the details go
 * to the party) or the form is. Audited with the contact columns redacted, so a discarded form leaves none of them in audit_log. The
 * `reference` is what the customer shows at the counter, unique among open forms. */
export const counterFormDetails = radcoreTable('counter_form_details', {
  jobId: uuid().primaryKey().references(() => jobs.id, { onDelete: 'cascade' }),
  reference: boundedText({ max: 8 }).notNull().unique(),
  name: boundedText({ max: 200 }).notNull(),
  phone: boundedText({ max: 10 }).notNull(),
  email: boundedText({ max: 254 }),
  city: boundedText({ max: 100 }),
  pincode: boundedText({ max: 6 }),
});

/** A job's history (ADR-011 §2): one row per move or event, append-only. Who and when are the row's own stamps. */
export const jobEvents = radcoreTable('job_events', {
  id: id(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  fromStatus: text(),
  toStatus: text().notNull(),
  reason: boundedText({ max: 500 }),
  technicianId: text(),
  // A reassignment to someone the rules wouldn't give it to: switched off, or not set up for the job's product type (W3).
  outsideRules: boolean().notNull().default(false),
}, (t) => [
  index('ix_job_events_job').on(t.jobId, t.createdAt),
  index('ix_job_events_technician').on(t.technicianId),
]);

/** A job's photos, at most 3 (positions 0 to 2), each a `job_photo` file. */
export const jobPhotos = radcoreTable('job_photos', {
  fileId: uuid().primaryKey().references(() => files.id, { onDelete: 'restrict' }),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  position: smallint().notNull(),
}, (t) => [
  uniqueIndex('ux_job_photos_job_position').on(t.jobId, t.position),
  check('ck_job_photos_position', sql`${t.position} between 0 and 2`),
]);

/** A job's signatures at intake: the customer's and the receiver's, each a `job_signature` file. */
export const jobSignatures = radcoreTable('job_signatures', {
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  signer: text().notNull(),
  fileId: uuid().notNull().unique().references(() => files.id, { onDelete: 'restrict' }),
}, (t) => [
  primaryKey({ name: 'pk_job_signatures', columns: [t.jobId, t.signer] }),
  check('ck_job_signatures_signer', sql`${t.signer} in ('customer', 'receiver')`),
]);
