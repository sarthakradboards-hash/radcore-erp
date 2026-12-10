// lib-hr's hiring (ADR-014 §2, RAD-212): openings and the people who apply to them. SQL zone (ADR-002 §3): `sql` only as
// a CHECK's argument. Kept, never deleted (D-12).
import { sql } from 'drizzle-orm';
import { boolean, check, index, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { employees } from './tables.ts';

/** A role being hired for, open or closed. */
export const openings = radcoreTable('openings', {
  id: id(),
  title: boundedText({ max: 80 }).notNull(),
  open: boolean().notNull().default(true),
});

/** Someone applying to an opening, moved through its stages. Phone (E.164) and email are pii(). Hiring them sets
 * `employee_id`, once. */
export const applicants = radcoreTable('applicants', {
  id: id(),
  openingId: uuid().notNull().references(() => openings.id, { onDelete: 'restrict' }),
  name: boundedText({ max: 120 }).notNull(),
  phone: boundedText({ max: 16 }),
  email: boundedText({ max: 254 }),
  stage: text().notNull().default('applied'),
  notes: boundedText({ max: 1000 }),
  employeeId: uuid().references(() => employees.id, { onDelete: 'restrict' }),
}, (t) => [
  index('ix_applicants_opening').on(t.openingId),
  uniqueIndex('ux_applicants_employee').on(t.employeeId),
  check('ck_applicants_stage', sql`${t.stage} in ('applied', 'interview', 'offer', 'hired', 'rejected')`),
  check('ck_applicants_hired', sql`(${t.stage} = 'hired') = (${t.employeeId} is not null)`),
]);
