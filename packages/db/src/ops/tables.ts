// The ops module's tables (ADR-001 §3, RAD-192): routines. Tasks follow the architect's ruling on the shared shape (O2).
import { sql } from 'drizzle-orm';
import { boolean, check, date, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { users } from '../platform/tables.ts';

/** A task template with who does it and how often. Paused, never deleted (D-12). on_day: weekly 1–7 (ISO weekday),
 * monthly 1–31 (past a month's end, its last day); none for daily. */
export const routines = radcoreTable('routines', {
  id: id(),
  title: boundedText({ max: 200 }).notNull(),
  assignee: uuid().notNull().references(() => users.id, { onDelete: 'restrict' }),
  every: text().notNull(),
  onDay: smallint(),
  startsOn: date({ mode: 'string' }).notNull(),
  active: boolean().notNull().default(true),
}, (t) => [
  check('ck_routines_every', sql`${t.every} in ('daily', 'weekly', 'monthly')`),
  check('ck_routines_on_day', sql`case ${t.every} when 'daily' then ${t.onDay} is null when 'weekly' then ${t.onDay} between 1 and 7
    else ${t.onDay} between 1 and 31 end`),
]);
