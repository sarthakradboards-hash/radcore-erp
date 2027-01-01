// lib-sales's credit notes (M3-10, RAD-114; ADR-007 §6; ADR-006 §6, F9, F25, F26). SQL zone (ADR-002 §3): `sql` only
// as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { openingInvoiceLines, openingInvoices } from '../accounts/tables-opening.ts';
import { accounts, journalEntries, parties } from '../accounts/tables.ts';
import { boundedText, createdMoment, id, json, money, percent, postingColumns, qty, radcoreTable } from '../columns.ts';
import { items, locations } from '../stock/tables.ts';
import { invoiceLines, invoices } from './tables.ts';

/** A credit note against one posted invoice (ADR-007 §6): value only, or goods back at the value they went out at; or
 * against one opening invoice from Vyapar (RAD-166), value only, with the buyer's GSTIN and our state kept as it posts.
 * Someone else approves it (credit_notes:approve, second factor), which posts it. `late`: past section 34's limit, its
 * tax goes to GST Borne on Late Credit Notes (F25). A counter refund (F26) is drafted with it and paid as it posts. */
export const creditNotes = radcoreTable('credit_notes', {
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  kind: text().notNull(),
  invoiceId: uuid().references(() => invoices.id, { onDelete: 'restrict' }),
  openingInvoiceId: uuid().references(() => openingInvoices.id, { onDelete: 'restrict' }),
  buyerGstin: text(),
  issuerStateCode: text(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  // Its invoice's owner, for record scope (ADR-007 §7).
  owner: text().notNull(),
  businessDate: date({ mode: 'string' }).notNull(),
  // Where goods back go; none for a value-only note.
  locationId: uuid().references(() => locations.id, { onDelete: 'restrict' }),
  reason: boundedText({ max: 500 }).notNull(),
  refundAmount: money(),
  refundAccountId: uuid().references(() => accounts.id, { onDelete: 'restrict' }),
  late: boolean().notNull().default(false),
  taxable: money().notNull().default('0'),
  cgst: money().notNull().default('0'),
  sgst: money().notNull().default('0'),
  igst: money().notNull().default('0'),
  roundOff: money({ signed: true }).notNull().default('0'),
  total: money().notNull().default('0'),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelledAt' }),
}, (t) => [
  check('ck_credit_notes_kind', sql`${t.kind} in ('value', 'goods') and (${t.kind} = 'goods') = (${t.locationId} is not null)`),
  check('ck_credit_notes_source', sql`num_nonnulls(${t.invoiceId}, ${t.openingInvoiceId}) = 1 and (${t.openingInvoiceId} is null
    or (${t.kind} = 'value' and (${t.status} = 'draft' or ${t.issuerStateCode} is not null)))`),
  check('ck_credit_notes_refund', sql`(${t.refundAmount} is null) = (${t.refundAccountId} is null) and coalesce(${t.refundAmount}, 1) > 0`),
  // ADR-005 §2's identity; the lines against it are checked at commit (RA006).
  check('ck_credit_notes_identity', sql`${t.total} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst} + ${t.roundOff}
    and abs(${t.roundOff}) < 1 and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  index('ix_credit_notes_invoice').on(t.invoiceId),
  index('ix_credit_notes_opening_invoice').on(t.openingInvoiceId),
  index('ix_credit_notes_party_date').on(t.partyId, t.businessDate),
  index('ix_credit_notes_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_credit_notes_owner').on(t.owner),
  index('ix_credit_notes_location').on(t.locationId),
  index('ix_credit_notes_refund_account').on(t.refundAccountId),
]);

/** A credit note's line, against what's left of one invoice line (ADR-007 §6): goods back with their picks, or a taxable
 * value. Posting copies the GST rate and writes the tax and, for goods, their share of COGS (`cost`, 0 for value).
 * shortcut: no cess columns while cess is held at 0 (CA-50); lib-gst's cess rates add them. */
export const creditNoteLines = radcoreTable('credit_note_lines', {
  id: id(),
  creditNoteId: uuid().notNull().references(() => creditNotes.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  invoiceLineId: uuid().references(() => invoiceLines.id, { onDelete: 'restrict' }),
  openingInvoiceLineId: uuid(),
  // An opening note's line has no invoice line to take its HSN from: the picked item's, kept as it posts.
  hsn: text(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }),
  picks: json(),
  taxable: money(),
  gstRate: percent(),
  gstRateSource: boundedText({ max: 200 }),
  cgst: money(),
  sgst: money(),
  igst: money(),
  lineTotal: money(),
  cost: money(),
  // Its invoice line's supply kind, copied at posting with the rate (ADR-010 §2, RAD-154); null only on a draft.
  supplyKind: text(),
  // The item's name as the line posted (D-066), stamped by stamp_item_name with the posted figures.
  itemName: text(),
}, (t) => [
  check('ck_credit_note_lines_item_name', sql`(${t.itemName} is null) = (${t.gstRate} is null)`),
  check('ck_credit_note_lines_source', sql`num_nonnulls(${t.invoiceLineId}, ${t.openingInvoiceLineId}) = 1`),
  check('ck_credit_note_lines_supply_kind', sql`(${t.supplyKind} is null) = (${t.gstRate} is null)
    and (${t.supplyKind} is null or ${t.supplyKind} in ('taxable', 'nil', 'exempt', 'non_gst'))`),
  uniqueIndex('ux_credit_note_lines_line').on(t.creditNoteId, t.lineNo),
  index('ix_credit_note_lines_invoice_line').on(t.invoiceLineId),
  index('ix_credit_note_lines_item').on(t.itemId),
  check('ck_credit_note_lines_kind', sql`(${t.qty} is null) = (${t.picks} is null) and (${t.qty} is not null or ${t.taxable} is not null)`),
  check('ck_credit_note_lines_posted', sql`num_nulls(${t.gstRate}, ${t.gstRateSource}, ${t.cgst}, ${t.sgst}, ${t.igst}, ${t.lineTotal}, ${t.cost}) in (0, 7)
    and (${t.lineTotal} is null or ${t.taxable} is not null)`),
  check('ck_credit_note_lines_identity', sql`${t.lineTotal} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst}
    and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  index('ix_credit_note_lines_opening_line').on(t.openingInvoiceLineId),
  // Named: the generated one is over 63 bytes.
  foreignKey({ name: 'fk_credit_note_lines_opening_line', columns: [t.openingInvoiceLineId], foreignColumns: [openingInvoiceLines.id] }).onDelete('restrict'),
]);
