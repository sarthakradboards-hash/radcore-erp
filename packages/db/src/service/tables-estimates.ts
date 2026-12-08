// lib-service's estimates (ADR-011 §7, §11; W5 RAD-184): a job's priced lines, a version each, frozen when sent. SQL zone
// (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, index, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable, unitPrice } from '../columns.ts';
import { files } from '../platform/tables.ts';
import { items } from '../stock/tables.ts';
import { jobs } from './tables-jobs.ts';

/** One version of a job's estimate. `draft` is being priced, `sent` waits for the customer, then `approved` or `declined`;
 * a version revised before an answer is `superseded`. `hash` is of the lines the customer is shown, set when sent. */
export const estimates = radcoreTable('estimates', {
  id: id(),
  jobId: uuid().notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  version: smallint().notNull(),
  status: text().notNull(),
  hash: text(),
  sentAt: timestamp({ withTimezone: true }),
  answeredAt: timestamp({ withTimezone: true }),
  // How the answer came: the service head records phone or in person; the customer's own link is W5's second PR.
  answeredHow: text(),
  declineReason: boundedText({ max: 500 }),
  // The name the customer typed to approve by their link, kept with the version and its hash (ADR-011 §7); personal data, redacted in the audit.
  answeredName: boundedText({ max: 100 }),
  // The signature they drew with it (ADR-011 §7): at most one per version, staged until the approval.
  signatureFileId: uuid().references(() => files.id),
}, (t) => [
  uniqueIndex('ux_estimates_job_version').on(t.jobId, t.version),
  uniqueIndex('ux_estimates_signature_file').on(t.signatureFileId),
  check('ck_estimates_status', sql`${t.status} in ('draft', 'sent', 'approved', 'declined', 'superseded')`),
  check('ck_estimates_how', sql`${t.answeredHow} in ('phone', 'in_person', 'link')`),
  check('ck_estimates_sent', sql`(${t.status} = 'draft') = (${t.hash} is null)`),
]);

/** A priced line: a part picked at diagnosis, or a service line (a non-stocked item, §6). A warranty line costs 0 (§4). */
export const estimateLines = radcoreTable('estimate_lines', {
  id: id(),
  estimateId: uuid().notNull().references(() => estimates.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  kind: text().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  quantity: smallint().notNull(),
  rate: unitPrice().notNull(),
  warranty: boolean().notNull().default(false),
}, (t) => [
  uniqueIndex('ux_estimate_lines_no').on(t.estimateId, t.lineNo),
  index('ix_estimate_lines_item').on(t.itemId),
  check('ck_estimate_lines_kind', sql`${t.kind} in ('part', 'service')`),
  check('ck_estimate_lines_quantity', sql`${t.quantity} between 1 and 99`),
  check('ck_estimate_lines_warranty', sql`not ${t.warranty} or ${t.rate} = 0`),
]);
