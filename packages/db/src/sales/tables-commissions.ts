// What an agent has earned (D-055): a row as an invoice posts, a negative one as goods or money go back or either document is
// cancelled. Worked out, never posted to the books; each row keeps the terms it was worked on.
import { sql } from 'drizzle-orm';
import { check, date, index, text, uuid } from 'drizzle-orm/pg-core';
import { id, money, radcoreTable } from '../columns.ts';
import { purchaseBills } from '../purchasing/tables-bills.ts';
import { agents } from './tables-agents.ts';
import { creditNotes } from './tables-credit.ts';
import { invoices } from './tables.ts';

export const commissions = radcoreTable('commissions', {
  id: id(),
  agentId: uuid().notNull().references(() => agents.partyId, { onDelete: 'restrict' }),
  invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'restrict' }),
  creditNoteId: uuid().references(() => creditNotes.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  // The scooters' value before GST that the row is about.
  value: money({ signed: true }).notNull(),
  basis: text().notNull(),
  rate: money().notNull(),
  amount: money({ signed: true }).notNull(),
}, (t) => [
  check('ck_commissions_basis', sql`${t.basis} in ('percent', 'fixed')`),
  index('ix_commissions_date').on(t.businessDate, t.agentId),
  index('ix_commissions_agent').on(t.agentId),
  index('ix_commissions_credit_note').on(t.creditNoteId),
  index('ix_commissions_invoice').on(t.invoiceId),
]);

// What each draft or posted bill carries of an invoice's commission (ADR-008 §7c): what was due, less what earlier bills
// held. Never changed: a deleted draft takes its lines with it, and a cancelled bill's no longer count.
export const commissionBillLines = radcoreTable('commission_bill_lines', {
  id: id(),
  agentId: uuid().notNull().references(() => agents.partyId, { onDelete: 'restrict' }),
  invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'restrict' }),
  billId: uuid().notNull().references(() => purchaseBills.id, { onDelete: 'cascade' }),
  amount: money({ signed: true }).notNull(),
  // The end of the month the bill was drafted for: an earlier one isn't drafted after it.
  upTo: date({ mode: 'string' }).notNull(),
}, (t) => [
  index('ix_commission_bill_lines_agent').on(t.agentId, t.invoiceId),
  index('ix_commission_bill_lines_invoice').on(t.invoiceId),
  index('ix_commission_bill_lines_bill').on(t.billId),
]);
