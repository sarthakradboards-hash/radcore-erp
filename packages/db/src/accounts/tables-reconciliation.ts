// lib-accounts' parallel month (M5-18, RAD-167; ADR-009 §14, GL-118 to GL-139). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument or a generated column.
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, numeric, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, json, qty, radcoreTable } from '../columns.ts';

/** A day whose Vyapar exports were compared: one row a day, run again until the owner signs its week. A person marks it
 * reconciled and the owner signs it; comparing again clears the mark. */
export const reconciliationDays = radcoreTable('reconciliation_days', {
  id: id(),
  businessDate: date({ mode: 'string' }).notNull().unique('ux_reconciliation_days_date'),
  status: text().notNull().default('queued'),
  // The newest run queued: an older one still in the queue changes nothing.
  runId: uuid().notNull(),
  problems: json().notNull().default([]),
  // The last compare that succeeded: the rows are its.
  comparedAt: timestamp({ withTimezone: true }),
  reconciledAt: timestamp({ withTimezone: true }),
  reconciledBy: text(),
  signedAt: timestamp({ withTimezone: true }),
  signedBy: text(),
}, (t) => [
  check('ck_reconciliation_days_status', sql`${t.status} in ('queued', 'refused', 'compared')`),
  check('ck_reconciliation_days_compared', sql`${t.status} <> 'compared' or ${t.comparedAt} is not null`),
  check('ck_reconciliation_days_reconciled', sql`num_nulls(${t.reconciledAt}, ${t.reconciledBy}) in (0, 2)
    and (${t.reconciledAt} is null or ${t.status} = 'compared')`),
  check('ck_reconciliation_days_signed', sql`num_nulls(${t.signedAt}, ${t.signedBy}) in (0, 2)
    and (${t.signedAt} is null or ${t.reconciledAt} is not null)`),
]);

/** A figure of the day (a total, or a party, account, item or document that differs): Vyapar's value, RadCore's, the
 * difference and its reason. Money and quantities alike, to 3 places. */
export const reconciliationRuns = radcoreTable('reconciliation_runs', {
  id: id(),
  businessDate: date({ mode: 'string' }).notNull(),
  figure: text().notNull(),
  name: boundedText({ max: 300 }).notNull().default(''),
  issue: text(),
  detail: boundedText({ max: 300 }),
  vyapar: qty({ signed: true }),
  radcore: qty({ signed: true }),
  difference: numeric({ precision: 18, scale: 3 }).notNull().generatedAlwaysAs(sql`coalesce(vyapar, 0) - coalesce(radcore, 0)`),
  needsReason: boolean().notNull(),
  reason: boundedText({ max: 500 }),
}, (t) => [
  check('ck_reconciliation_runs_figure', sql`${t.figure} ~ '^[a-z_]+([.][a-z_]+)?$'`),
  check('ck_reconciliation_runs_issue', sql`${t.issue} in ('only_vyapar', 'only_radcore', 'amount', 'party', 'tax_head', 'date')`),
  check('ck_reconciliation_runs_difference', sql`${t.difference} <> 'NaN'`),
  unique('ux_reconciliation_runs_figure').on(t.businessDate, t.figure, t.name, t.issue).nullsNotDistinct(),
  foreignKey({ name: 'fk_reconciliation_runs_day', columns: [t.businessDate], foreignColumns: [reconciliationDays.businessDate] }),
]);
