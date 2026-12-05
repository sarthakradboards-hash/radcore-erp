// The ops module's tables (ADR-001 §3, ADR-012 §2-3): tasks, shared by routines (RAD-192) and the task board (RAD-193), and projects.
// The shape is the architect's 5 Dec ruling. SQL zone (ADR-002 §3): `sql` only as a CHECK's argument or a generated column.
import { isNull, sql } from 'drizzle-orm';
import { check, date, index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, radcoreTable } from '../columns.ts';

/** A project on the task board (RAD-193). Closed, never deleted (D-12); a closed one takes no new tasks. Two open
 * projects can't share a name, whatever its case or spacing. */
export const projects = radcoreTable('projects', {
  id: id(),
  name: boundedText({ max: 120 }).notNull(),
  /** `user:<id>`; only tasks:allocate changes it, and being it grants nothing by itself (ADR-012 §3). */
  owner: text().notNull(),
  closedAt: timestamp({ withTimezone: true, mode: 'string' }),
  nameKey: text().notNull().generatedAlwaysAs(sql`upper(btrim(name))`),
}, (t) => [
  uniqueIndex('ux_projects_open_name').on(t.nameKey).where(isNull(t.closedAt)),
  check('ck_projects_owner', sql`${t.owner} ~ '^user:[0-9a-f-]{36}$'`),
]);

/** A piece of work (RAD-192, RAD-193): from a routine, on a project, or on its own. `owner` (`user:<id>`) is E7's scope;
 * none is "not allocated yet", seen only with tasks:allocate. Done stamps when and by whom; moving it back clears both. */
export const tasks = radcoreTable('tasks', {
  id: id(), createdAt: createdMoment(),
  title: boundedText({ max: 200 }).notNull(),
  owner: text(),
  status: text().notNull().default('todo'),
  dueOn: date({ mode: 'string' }),
  doneAt: timestamp({ withTimezone: true, mode: 'string' }),
  doneBy: text(),
  projectId: uuid().references(() => projects.id, { onDelete: 'restrict' }),
}, (t) => [
  index('ix_tasks_owner_status').on(t.owner, t.status, t.dueOn),
  index('ix_tasks_project_status').on(t.projectId, t.status, t.dueOn),
  check('ck_tasks_owner', sql`${t.owner} ~ '^user:[0-9a-f-]{36}$'`),
  check('ck_tasks_status', sql`${t.status} in ('todo', 'doing', 'done')`),
  check('ck_tasks_done', sql`(${t.status} = 'done') = (${t.doneAt} is not null) and (${t.doneAt} is null) = (${t.doneBy} is null)`),
]);
