// lib-accounts' transfers between the company's own money accounts (RAD-165's first PR; the architect on RAD-168;
// ADR-006 §6, F19). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { check, date, index, text, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, money, postingColumns, radcoreTable } from '../columns.ts';
import { accounts, journalEntries } from './tables.ts';

/** Money moved between our own Cash or Bank accounts (F19; ADR-005 §7b), posted as it's recorded, entry `transfer`. */
export const transfers = radcoreTable('transfers', {
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  businessDate: date({ mode: 'string' }).notNull(),
  fromAccountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  toAccountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  amount: money().notNull(),
  // A deposit slip or UTR, for the bank statement (M5-13).
  reference: boundedText({ max: 40 }),
  notes: boundedText({ max: 500 }),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelEntryId', posted: 'withEntry' }),
}, (t) => [
  check('ck_transfers_figures', sql`${t.amount} > 0 and ${t.fromAccountId} <> ${t.toAccountId}`),
  index('ix_transfers_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_transfers_from').on(t.fromAccountId),
  index('ix_transfers_to').on(t.toAccountId),
]);
