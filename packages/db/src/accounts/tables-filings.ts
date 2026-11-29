// lib-accounts' filed-month lock (M5-08, RAD-156; ADR-009 §5, §7; RC-012). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument.
import { isNull, sql } from 'drizzle-orm';
import { check, date, index, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, json, money, radcoreTable } from '../columns.ts';
import { accounts, journalEntries } from './tables.ts';

/**
 * The filed-month lock (ADR-009 §5): one row. `gstr1_through` and `gstr3b_through` are each the last day of the latest
 * month that return is filed for. A posting reads it FOR SHARE after the period lock (lockPeriod), and marking or
 * undoing a filing takes it FOR UPDATE, so it waits for the postings in flight. It moves only through
 * radcore.set_filed_lock; the app login may lock the row, never write it.
 */
export const gstFiledLock = radcoreTable('gst_filed_lock', {
  id: smallint().primaryKey().default(1),
  gstr1Through: date({ mode: 'string' }),
  gstr3bThrough: date({ mode: 'string' }),
}, (t) => [check('ck_gst_filed_lock_one', sql`${t.id} = 1`)]);

/**
 * A return marked filed (ADR-009 §5): the return, its month (the 1st), the ARN as the portal gives it, the day it was
 * filed, and what the books said then (the snapshot and its SHA-256), kept for good. One live filing per return and
 * month; an undone one keeps its row and snapshot (`undone_at`).
 */
export const gstFilings = radcoreTable('gst_filings', {
  id: id(),
  return: text().notNull(),
  month: date({ mode: 'string' }).notNull(),
  arn: boundedText({ max: 40 }).notNull(),
  filedOn: date({ mode: 'string' }).notNull(),
  snapshot: json().notNull(),
  snapshotSha256: text().notNull(),
  undoneAt: timestamp({ withTimezone: true }),
}, (t) => [
  check('ck_gst_filings_return', sql`${t.return} in ('gstr1', 'gstr3b')`),
  check('ck_gst_filings_month', sql`extract(day from ${t.month}) = 1`),
  check('ck_gst_filings_sha256', sql`${t.snapshotSha256} ~ '^[0-9a-f]{64}$'`),
  uniqueIndex('ux_gst_filings_live').on(t.return, t.month).where(isNull(t.undoneAt)),
]);

/**
 * A request to undo a filing (ADR-009 §5, D-06): asked under gst:file with a reason, approved by someone else holding
 * books:unlock (`gst-filing-undo` approvals). `through_was` is where that return's lock stood when it was asked: the
 * version approved names the lock as it is now, so a request a later filing made stale is refused (`version_changed`).
 * `applied_at` is set once, when the approval marks the filing undone.
 */
export const filingUndoRequests = radcoreTable('filing_undo_requests', {
  id: id(),
  filingId: uuid().notNull().references(() => gstFilings.id, { onDelete: 'restrict' }),
  reason: boundedText({ max: 500 }).notNull(),
  throughWas: date({ mode: 'string' }),
  appliedAt: timestamp({ withTimezone: true }),
}, (t) => [index('ix_filing_undo_requests_filing').on(t.filingId)]);

/**
 * Cash paid into the GST portal's cash ledger (M5-07, RAD-164; ADR-010 §8): a challan (its CPIN, and the CIN the bank
 * gave for it), the day, the bank account it was paid from, and how much by head. It posts Dr GST Cash Ledger, Cr
 * the bank (`gst_payment`); the ledger's balance by head is these heads less the cash each filed 3B's settlement used.
 */
export const gstPayments = radcoreTable('gst_payments', {
  id: id(), createdAt: createdMoment(),
  number: text().notNull(),
  businessDate: date({ mode: 'string' }).notNull(),
  cpin: text().notNull(),
  cin: text().notNull(),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  igst: money().notNull(), cgst: money().notNull(), sgst: money().notNull(), cess: money().notNull(), amount: money().notNull(),
  // Set by its posting, in the same save, once the payment has an id for the entry to name.
  postedEntryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
  // Cancelled (RAD-164 PR 3; ADR-010 §13): when, why, and the entry mirroring its posting.
  cancelledAt: timestamp({ withTimezone: true }),
  cancelReason: boundedText({ max: 500 }),
  cancelEntryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_gst_payments_cancelled', sql`(${t.cancelledAt} is null) = (${t.cancelEntryId} is null) and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  index('ix_gst_payments_cancel_entry').on(t.cancelEntryId),
  check('ck_gst_payments_cpin', sql`${t.cpin} ~ '^[0-9]{14}$'`),
  check('ck_gst_payments_cin', sql`${t.cin} ~ '^[0-9]{14}[A-Z0-9]{4}$'`),
  check('ck_gst_payments_heads', sql`${t.amount} = ${t.igst} + ${t.cgst} + ${t.sgst} + ${t.cess} and ${t.amount} > 0`),
  uniqueIndex('ux_gst_payments_number').on(t.number),
  // One live payment per CPIN: a cancelled one's CPIN may be recorded again, rightly this time (auditor-2 on #512).
  uniqueIndex('ux_gst_payments_cpin').on(t.cpin).where(isNull(t.cancelledAt)),
  index('ix_gst_payments_account').on(t.accountId),
  index('ix_gst_payments_entry').on(t.postedEntryId),
  index('ix_gst_payments_page').on(t.businessDate, t.createdAt, t.id),
]);

/**
 * A month's 3B adjustment, entered by a person with its reason (ADR-010 §6, RAD-155): a reversal of credit (4(B)(2),
 * Rule 37's 180 days for example) or a reclaim of credit reversed before (4(D)(1)), by head. It sits on the month's
 * draft 3B, removable until that 3B is filed, and posts with its settlement: a reversal Dr ITC Reversed (Reclaimable),
 * Cr Input GST; a reclaim the reverse. Who entered it is created_by.
 */
export const gstAdjustments = radcoreTable('gst_adjustments', {
  id: id(), createdAt: createdMoment(),
  month: date({ mode: 'string' }).notNull(),
  kind: text().notNull(),
  igst: money().notNull(), cgst: money().notNull(), sgst: money().notNull(), cess: money().notNull(),
  reason: boundedText({ max: 500 }).notNull(),
}, (t) => [
  check('ck_gst_adjustments_kind', sql`${t.kind} in ('reversal', 'reclaim')`),
  check('ck_gst_adjustments_month', sql`extract(day from ${t.month}) = 1`),
  check('ck_gst_adjustments_some', sql`${t.igst} + ${t.cgst} + ${t.sgst} + ${t.cess} > 0`),
  index('ix_gst_adjustments_month').on(t.month, t.createdAt, t.id),
]);
