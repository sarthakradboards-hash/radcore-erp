// lib-accounts' period lock and year close (M5-09, RAD-157; ADR-009 §6, §7). SQL zone (ADR-002 §3): `sql` only as a
// CHECK's argument.
import { isNull, sql } from 'drizzle-orm';
import { check, date, index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, json, radcoreTable } from '../columns.ts';
import { financialYears } from './tables.ts';

/** A request to move the period lock back, or reopen the latest closed year (ADR-009 §6; D-06), approved by someone else
 * under books:unlock. `lock_was` is in the approved version, so a request the lock moved past is stale. */
export const periodUnlockRequests = radcoreTable('period_unlock_requests', {
  id: id(),
  kind: text().notNull(),
  through: date({ mode: 'string' }).notNull(),
  reason: boundedText({ max: 500 }).notNull(),
  lockWas: date({ mode: 'string' }).notNull(),
  appliedAt: timestamp({ withTimezone: true }),
}, (t) => [
  check('ck_period_unlock_requests_kind', sql`${t.kind} in ('move_back', 'reopen_year')`),
  check('ck_period_unlock_requests_back', sql`${t.through} < ${t.lockWas}`),
]);

/** A year's close (F20; ADR-009 §6) and its ticked checklist. Its `year_close` entry's source, so a year closed again
 * posts a new entry. One live close a year. */
export const yearCloses = radcoreTable('year_closes', {
  id: id(),
  fyStart: date({ mode: 'string' }).notNull().references(() => financialYears.start, { onDelete: 'restrict' }),
  ticks: json().notNull(),
  reopenedAt: timestamp({ withTimezone: true }),
  reopenedBy: uuid().references(() => periodUnlockRequests.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_year_closes_reopened', sql`(${t.reopenedAt} is null) = (${t.reopenedBy} is null)`),
  uniqueIndex('ux_year_closes_live').on(t.fyStart).where(isNull(t.reopenedAt)),
  index('ix_year_closes_fy_start').on(t.fyStart),
  index('ix_year_closes_reopened_by').on(t.reopenedBy),
]);
