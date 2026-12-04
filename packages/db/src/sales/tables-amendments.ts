// lib-sales's GSTIN amendments to filed invoices (M5-04, RAD-154; ADR-010 §5). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument.
import { sql } from 'drizzle-orm';
import { check, date, index, integer, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { invoices } from './tables.ts';

/** A filed invoice's buyer GSTIN corrected within its state (ADR-010 §5), reported in GSTR-1 9A for its date's month.
 * Numbered per invoice under its lock, so the last is the highest (auditor-2 on #477). A wrong one is amended again. */
export const invoiceAmendments = radcoreTable('invoice_amendments', {
  id: id(),
  invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'restrict' }),
  amendmentNo: integer().notNull(),
  businessDate: date({ mode: 'string' }).notNull(),
  oldGstin: boundedText({ max: 15 }).notNull(),
  newGstin: boundedText({ max: 15 }).notNull(),
  reason: boundedText({ max: 500 }).notNull(),
}, (t) => [
  uniqueIndex('ux_invoice_amendments_no').on(t.invoiceId, t.amendmentNo),
  check('ck_invoice_amendments_amendment_no', sql`${t.amendmentNo} > 0`),
  index('ix_invoice_amendments_date').on(t.businessDate),
  check('ck_invoice_amendments_same_state', sql`${t.newGstin} <> ${t.oldGstin} and left(${t.newGstin}, 2) = left(${t.oldGstin}, 2)`),
]);
