// lib-service's supplier warranty claims (ADR-011 §10, §11; W12 RAD-191). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { check, date, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { parties } from '../accounts/tables.ts';
import { boundedText, createdMoment, id, radcoreTable } from '../columns.ts';
import { supplierCredits } from '../purchasing/tables-credits.ts';
import { jobParts } from './tables-work.ts';

/** A claim on one supplier for fitted parts: `open` until the supplier's credit note is booked against it (`credited`), or given
 * up (`cancelled`). Its credit is the lib-purchasing document, one per claim. */
export const warrantyClaims = radcoreTable('warranty_claims', {
  id: id(), createdAt: createdMoment(),
  supplierId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  claimedOn: date({ mode: 'string' }).notNull(),
  status: text().notNull().default('open'),
  notes: boundedText({ max: 500 }),
  creditId: uuid().references(() => supplierCredits.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_warranty_claims_status', sql`${t.status} in ('open', 'credited', 'cancelled')`),
  check('ck_warranty_claims_credit', sql`(${t.status} = 'credited') = (${t.creditId} is not null)`),
  uniqueIndex('ux_warranty_claims_credit').on(t.creditId),
  index('ix_warranty_claims_supplier').on(t.supplierId),
  index('ix_warranty_claims_date').on(t.claimedOn, t.createdAt, t.id),
]);

/** A claim's line: a fitted part and how many of it. A part's claims never add up to more than was fitted (the service checks, under
 * the job's lock); a claim names a part once. */
export const warrantyClaimLines = radcoreTable('warranty_claim_lines', {
  id: id(),
  claimId: uuid().notNull().references(() => warrantyClaims.id, { onDelete: 'cascade' }),
  jobPartId: uuid().notNull().references(() => jobParts.id, { onDelete: 'restrict' }),
  count: smallint().notNull(),
}, (t) => [
  check('ck_warranty_claim_lines_quantity', sql`${t.count} between 1 and 99`),
  uniqueIndex('ux_warranty_claim_lines_part').on(t.claimId, t.jobPartId),
  index('ix_warranty_claim_lines_part').on(t.jobPartId),
]);
