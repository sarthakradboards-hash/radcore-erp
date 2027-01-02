// What an agent has earned (D-055): a row as an invoice posts, a negative one as goods or money go back or either document is
// cancelled. Worked out, never posted to the books; each row keeps the terms it was worked on.
import { sql } from 'drizzle-orm';
import { check, date, index, text, uuid } from 'drizzle-orm/pg-core';
import { id, money, radcoreTable } from '../columns.ts';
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
