// lib-stock's job work (M4-07, RAD-142; ADR-008 §1, §2, §11, §14; ADR-006 §6, F16). SQL zone (ADR-002 §3): `sql` only
// as a CHECK's argument. A challan sends inputs to a job worker's place; a receipt accounts for them. Each is inserted,
// given its lines and posted in one save; #185's generic guards keep it as posted.
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries, parties } from '../accounts/tables.ts';
import { boundedText, createdMoment, id, json, money, postingColumns, qty, radcoreTable, unitPrice } from '../columns.ts';
import { items, locations } from './tables.ts';

const posting = () => ({
  status: text().notNull().default('draft'),
  number: text().unique(),
  businessDate: date({ mode: 'string' }).notNull(),
  notes: boundedText({ max: 500 }),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelledAt' }),
});

/** A job work challan (§11, F16; Rule 55): inputs from a place of ours to the job worker's (`to_id`, kind `job_work`). */
export const jobWorkChallans = radcoreTable('job_work_challans', {
  id: id(), createdAt: createdMoment(),
  fromId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  toId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  ...posting(),
}, (t) => [
  check('ck_job_work_challans_places', sql`${t.fromId} <> ${t.toId}`),
  index('ix_job_work_challans_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_job_work_challans_party').on(t.partyId),
  index('ix_job_work_challans_from').on(t.fromId),
  index('ix_job_work_challans_to').on(t.toId),
  index('ix_job_work_challans_created_by').on(t.createdBy),
]);

/** Whether a posted challan is closed (§11): its receipts account for everything it sent. Its own row, as a posted
 * challan changes only by being cancelled (#185's guard). */
export const jobWorkChallanStates = radcoreTable('job_work_challan_states', {
  challanId: uuid().primaryKey().references(() => jobWorkChallans.id, { onDelete: 'cascade' }),
  closed: boolean().notNull().default(false),
}, (t) => [index('ix_job_work_challan_states_closed').on(t.closed)]);

export const jobWorkChallanLines = radcoreTable('job_work_challan_lines', {
  id: id(),
  challanId: uuid().notNull().references(() => jobWorkChallans.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  picks: json().notNull(),
  value: money(),
  // The item's name as the line posted (D-066), stamped by stamp_item_name with the posted figures.
  itemName: text(),
}, (t) => [
  check('ck_job_work_challan_lines_item_name', sql`(${t.itemName} is null) = (${t.value} is null)`),
  uniqueIndex('ux_job_work_challan_lines_line').on(t.challanId, t.lineNo),
  index('ix_job_work_challan_lines_item').on(t.itemId),
]);

/** A job work receipt (§11, F16): goods made and inputs back. Its number names the batch of what it made (RC-130); its
 * charges accrue to Job Work Charges to be Billed. */
export const jobWorkReceipts = radcoreTable('job_work_receipts', {
  id: id(), createdAt: createdMoment(),
  challanId: uuid().notNull().references(() => jobWorkChallans.id, { onDelete: 'restrict' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  charges: money(),
  ...posting(),
}, (t) => [
  index('ix_job_work_receipts_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_job_work_receipts_challan').on(t.challanId),
  index('ix_job_work_receipts_location').on(t.locationId),
  index('ix_job_work_receipts_created_by').on(t.createdBy),
]);

/** A receipt's line, answering one challan line: what was made, and of the inputs what was used, back and lost. */
export const jobWorkReceiptLines = radcoreTable('job_work_receipt_lines', {
  id: id(),
  receiptId: uuid().notNull().references(() => jobWorkReceipts.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  challanLineId: uuid().notNull(),
  madeItemId: uuid().references(() => items.id, { onDelete: 'restrict' }),
  madeQty: qty({ line: true }),
  chargeRate: unitPrice(),
  madeSerials: json(),
  used: qty().notNull(),
  usedPicks: json().notNull(),
  back: qty().notNull(),
  backPicks: json().notNull(),
  lost: qty().notNull(),
  lostPicks: json().notNull(),
  usedValue: money(),
  charge: money(),
  lostValue: money(),
}, (t) => [
  uniqueIndex('ux_job_work_receipt_lines_line').on(t.receiptId, t.lineNo),
  // Named, as the generated name runs past 63 bytes.
  foreignKey({ name: 'fk_job_work_receipt_lines_challan_line', columns: [t.challanLineId], foreignColumns: [jobWorkChallanLines.id] })
    .onDelete('restrict'),
  index('ix_job_work_receipt_lines_challan_line').on(t.challanLineId),
  index('ix_job_work_receipt_lines_made_item').on(t.madeItemId),
  check('ck_job_work_receipt_lines_made', sql`(${t.madeItemId} is null) = (${t.madeQty} is null) and (${t.madeItemId} is null) = (${t.chargeRate} is null)`),
  check('ck_job_work_receipt_lines_parts', sql`${t.used} >= 0 and ${t.back} >= 0 and ${t.lost} >= 0 and ${t.used} + ${t.back} + ${t.lost} > 0`),
]);
