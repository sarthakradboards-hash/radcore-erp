// lib-accounts' filed-month lock (M5-08, RAD-156; ADR-009 §5, §7; RC-012). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument.
import { isNull, sql } from 'drizzle-orm';
import { check, date, index, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, json, money, radcoreTable } from '../columns.ts';
import { accounts, journalEntries } from './tables.ts';

/** The filed-month lock (ADR-009 §5): the last day of each return's latest filed month. A posting reads it FOR SHARE
 * after the period lock; a filing or undo takes it FOR UPDATE, so it waits for postings in flight. It moves only
 * through radcore.set_filed_lock. */
export const gstFiledLock = radcoreTable('gst_filed_lock', {
  id: smallint().primaryKey().default(1),
  gstr1Through: date({ mode: 'string' }),
  gstr3bThrough: date({ mode: 'string' }),
}, (t) => [check('ck_gst_filed_lock_one', sql`${t.id} = 1`)]);

/** A return marked filed (ADR-009 §5), with what the books said then, kept for good. One live filing per return and
 * month; an undone one keeps its row. */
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

/** A request to undo a filing (ADR-009 §5, D-06), approved by someone else under books:unlock. `through_was`, the lock
 * when it was asked, is in the approved version, so a later filing makes it stale (`version_changed`). */
export const filingUndoRequests = radcoreTable('filing_undo_requests', {
  id: id(),
  filingId: uuid().notNull().references(() => gstFilings.id, { onDelete: 'restrict' }),
  reason: boundedText({ max: 500 }).notNull(),
  throughWas: date({ mode: 'string' }),
  appliedAt: timestamp({ withTimezone: true }),
}, (t) => [index('ix_filing_undo_requests_filing').on(t.filingId)]);

/** Cash paid into the GST portal's cash ledger by challan (M5-07, RAD-164; ADR-010 §8): Dr GST Cash Ledger, Cr the
 * bank. The ledger's balance by head is these less what each filed 3B's settlement used. */
export const gstPayments = radcoreTable('gst_payments', {
  id: id(), createdAt: createdMoment(),
  number: text().notNull(),
  businessDate: date({ mode: 'string' }).notNull(),
  cpin: text().notNull(),
  cin: text().notNull(),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  igst: money().notNull(), cgst: money().notNull(), sgst: money().notNull(), cess: money().notNull(), amount: money().notNull(),
  // Set by its posting, in the same save.
  postedEntryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
  // RAD-164 PR 3; ADR-010 §13.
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
  // A cancelled one's CPIN may be recorded again (auditor-2 on #512).
  uniqueIndex('ux_gst_payments_cpin').on(t.cpin).where(isNull(t.cancelledAt)),
  index('ix_gst_payments_account').on(t.accountId),
  index('ix_gst_payments_entry').on(t.postedEntryId),
  index('ix_gst_payments_page').on(t.businessDate, t.createdAt, t.id),
]);

/** A month's 3B adjustment (ADR-010 §6, RAD-155): a reversal of credit (4(B)(2)) or a reclaim (4(D)(1)). Removable until
 * that 3B is filed; posts with its settlement (Dr ITC Reversed (Reclaimable), Cr Input GST, or the reverse). */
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
