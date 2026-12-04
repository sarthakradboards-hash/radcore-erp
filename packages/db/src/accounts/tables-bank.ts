// lib-accounts' bank statements (M5-11, RAD-159; ADR-009 §11; RC-135, RC-136). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument. Statement lines aren't ledger rows: nothing posts at import.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, foreignKey, index, integer, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, json, money, radcoreTable } from '../columns.ts';
import { files } from '../platform/tables.ts';
import { accounts, journalLines } from './tables.ts';

/** How one bank account's statements are laid out (GL-053), set at the first upload. Its row is also the account's
 * import lock: an import takes it FOR UPDATE, so two files for one account are checked one after the other. */
export const statementFormats = radcoreTable('statement_formats', {
  accountId: uuid().primaryKey().references(() => accounts.id, { onDelete: 'restrict' }),
  dateColumn: boundedText({ max: 100 }).notNull(),
  narrationColumn: boundedText({ max: 100 }).notNull(),
  referenceColumn: boundedText({ max: 100 }),
  withdrawalColumn: boundedText({ max: 100 }).notNull(),
  depositColumn: boundedText({ max: 100 }).notNull(),
  balanceColumn: boundedText({ max: 100 }).notNull(),
  newestFirst: boolean().notNull(),
});

/** One uploaded statement's import (ADR-009 §11), checked and stored by the worker in one transaction, all or nothing. */
export const statementImports = radcoreTable('statement_imports', {
  id: id(), createdAt: createdMoment(),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  fileId: uuid().notNull().references(() => files.id, { onDelete: 'restrict' }),
  status: text().notNull().default('queued'),
  newLines: integer(),
  presentLines: integer(),
  // [{ row, column, message }], at most 200, or one for the whole file on row 0.
  refusals: json(),
}, (t) => [
  check('ck_statement_imports_status', sql`${t.status} in ('queued', 'imported', 'refused', 'undone')`),
  check('ck_statement_imports_counts', sql`(${t.status} in ('imported', 'undone')) = (${t.newLines} is not null and ${t.presentLines} is not null)`),
  index('ix_statement_imports_account').on(t.accountId),
  index('ix_statement_imports_file').on(t.fileId),
]);

/** A bank statement's line, as the bank gave it (ADR-009 §11). Already present when it equals a stored line's key
 * (RC-136): the running balance keeps two like payments apart. `seq` is the statement's own order within an import. */
export const bankStatementLines = radcoreTable('bank_statement_lines', {
  id: id(),
  seq: bigint({ mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  importId: uuid().notNull().references(() => statementImports.id, { onDelete: 'restrict' }),
  rowNo: integer().notNull(),
  valueDate: date({ mode: 'string' }).notNull(),
  narration: boundedText({ max: 500 }).notNull(),
  reference: boundedText({ max: 100 }).notNull(),
  direction: text().notNull(),
  amount: money().notNull(),
  balance: money({ signed: true }).notNull(),
}, (t) => [
  check('ck_bank_statement_lines_direction', sql`${t.direction} in ('in', 'out')`),
  check('ck_bank_statement_lines_above_zero', sql`${t.amount} > 0`),
  uniqueIndex('ux_bank_statement_lines_present').on(t.accountId, t.valueDate, t.direction, t.amount, t.balance, t.reference),
  index('ix_bank_statement_lines_account_date').on(t.accountId, t.valueDate, t.seq),
  index('ix_bank_statement_lines_import').on(t.importId),
]);

/** A match (M5-13, RAD-165; ADR-009 §12; RC-210): statement lines and journal lines of one bank account with equal signed
 * totals (checked at commit, `match_unbalanced`). Unmatching deletes its links and stamps the match. */
export const bankMatches = radcoreTable('bank_matches', {
  id: id(),
  accountId: uuid().notNull().references(() => accounts.id, { onDelete: 'restrict' }),
  kind: text().notNull(),
  unmatchedAt: timestamp({ withTimezone: true }),
  unmatchReason: boundedText({ max: 500 }),
}, (t) => [
  check('ck_bank_matches_kind', sql`${t.kind} in ('manual', 'auto')`),
  check('ck_bank_matches_unmatched', sql`(${t.unmatchedAt} is null) = (${t.unmatchReason} is null)`),
  index('ix_bank_matches_account').on(t.accountId),
]);

export const bankMatchStatementLines = radcoreTable('bank_match_statement_lines', {
  matchId: uuid().notNull().references(() => bankMatches.id, { onDelete: 'restrict' }),
  statementLineId: uuid().notNull(),
}, (t) => [
  primaryKey({ name: 'pk_bank_match_statement_lines', columns: [t.matchId, t.statementLineId] }),
  // Named, as the generated name runs past 63 bytes.
  foreignKey({ name: 'fk_bank_match_statement_lines_line', columns: [t.statementLineId], foreignColumns: [bankStatementLines.id] })
    .onDelete('restrict'),
  uniqueIndex('ux_bank_match_statement_lines_line').on(t.statementLineId),
]);

export const bankMatchJournalLines = radcoreTable('bank_match_journal_lines', {
  matchId: uuid().notNull().references(() => bankMatches.id, { onDelete: 'restrict' }),
  journalLineId: uuid().notNull().references(() => journalLines.id, { onDelete: 'restrict' }),
}, (t) => [
  primaryKey({ name: 'pk_bank_match_journal_lines', columns: [t.matchId, t.journalLineId] }),
  uniqueIndex('ux_bank_match_journal_lines_line').on(t.journalLineId),
]);
