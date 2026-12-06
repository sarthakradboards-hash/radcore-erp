// A supplier's credit note (W12, RAD-191; ADR-011 §10; ADR-006's supplier_credit entry). SQL zone (ADR-002 §3): `sql` only as
// a CHECK's or a generated column's argument. Written once, as it posts: its note's number, date and file, its lines at
// the note's rates, the tax it reverses. It's a payable credit (ADR-005 §7a). Its owner is its maker.
import { sql } from 'drizzle-orm';
import { check, date, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries, parties } from '../accounts/tables.ts';
import { boundedText, createdMoment, id, money, percent, qty, radcoreTable, unitPrice } from '../columns.ts';
import { files } from '../platform/tables.ts';
import { items } from '../stock/tables.ts';

export const supplierCredits = radcoreTable('supplier_credits', {
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('posted'),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  // The supplier's own number for the note, unique per supplier and year as a bill's is, upper-cased and trimmed.
  noteNumber: boundedText({ max: 40 }).notNull(),
  noteKey: text().notNull().generatedAlwaysAs(sql`upper(btrim(note_number))`),
  noteDate: date({ mode: 'string' }).notNull(),
  // The financial year of the note's date, as a bill's is: the number is unique per supplier per year.
  noteFy: date({ mode: 'string' }).notNull()
    .generatedAlwaysAs(sql`make_date(extract(year from note_date)::int - (extract(month from note_date) < 4)::int, 4, 1)`),
  supplierGstin: text(),
  fileId: uuid().notNull().references(() => files.id, { onDelete: 'restrict' }),
  placeOfSupply: text().notNull(),
  taxable: money().notNull(), cgst: money().notNull(), sgst: money().notNull(), igst: money().notNull(),
  roundOff: money({ signed: true }).notNull(), total: money().notNull(),
  // Set by its posting, in the same save.
  postedEntryId: uuid().references(() => journalEntries.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_supplier_credits_status', sql`${t.status} = 'posted'`),
  check('ck_supplier_credits_place', sql`${t.placeOfSupply} ~ '^[0-9]{2}$'`),
  check('ck_supplier_credits_identity', sql`${t.total} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst} + ${t.roundOff}
    and abs(${t.roundOff}) < 1 and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  uniqueIndex('ux_supplier_credits_note').on(t.partyId, t.noteFy, t.noteKey),
  index('ix_supplier_credits_file').on(t.fileId),
  index('ix_supplier_credits_posted_entry').on(t.postedEntryId),
  index('ix_supplier_credits_date').on(t.businessDate, t.createdAt, t.id),
]);

export const supplierCreditLines = radcoreTable('supplier_credit_lines', {
  id: id(),
  creditId: uuid().notNull().references(() => supplierCredits.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  rate: unitPrice().notNull(),
  gstRate: percent().notNull(), gstRateSource: boundedText({ max: 200 }).notNull(),
  taxable: money().notNull(), cgst: money().notNull(), sgst: money().notNull(), igst: money().notNull(), lineTotal: money().notNull(),
}, (t) => [
  uniqueIndex('ux_supplier_credit_lines_line').on(t.creditId, t.lineNo),
  index('ix_supplier_credit_lines_item').on(t.itemId),
]);
