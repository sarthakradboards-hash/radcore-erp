// The ops module's assets and maintenance plans (ADR-012 §5, RAD-210). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, money, radcoreTable } from '../columns.ts';

/** Something the company owns and looks after (RAD-210). Switched off, never deleted (D-12). `holder` is `user:<id>`;
 * `place` is plain text, since lib-ops reads no other module's master (ADR-001 §4). */
export const assets = radcoreTable('assets', {
  id: id(),
  name: boundedText({ max: 100 }).notNull(),
  serial: boundedText({ max: 60 }),
  place: boundedText({ max: 120 }),
  boughtOn: date({ mode: 'string' }),
  value: money(),
  holder: text(),
  active: boolean().notNull().default(true),
}, (t) => [check('ck_assets_holder', sql`${t.holder} ~ '^user:[0-9a-f-]{36}$'`)]);

/** A visit that repeats: every `every` days, weeks or months from the day the last one was done (ADR-012 §5). Switched
 * off, never deleted; the open task it made stays until it's done. */
export const maintenancePlans = radcoreTable('maintenance_plans', {
  id: id(),
  assetId: uuid().notNull().references(() => assets.id, { onDelete: 'restrict' }),
  title: boundedText({ max: 90 }).notNull(),
  every: smallint().notNull(),
  unit: text().notNull(),
  assignee: text().notNull(),
  active: boolean().notNull().default(true),
}, (t) => [
  index('ix_plans_asset').on(t.assetId),
  check('ck_plans_every', sql`${t.every} between 1 and 999`),
  check('ck_plans_unit', sql`${t.unit} in ('days', 'weeks', 'months')`),
  check('ck_plans_assignee', sql`${t.assignee} ~ '^user:[0-9a-f-]{36}$'`),
]);
