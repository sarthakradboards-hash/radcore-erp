// lib-ops's route contracts (ADR-001 §6, §7a): declared once, shared by the API and the web app. Like every contract
// file it imports only zod and lib-common (D5), so the browser can load it. RAD-193 (M6-O2): projects and the task
// board. A task's owner is the person it's allocated to; none is "not allocated yet".
import { dateString, idString, listInput, listOf, principalOut, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** A task's column on the board. Done stamps when; moving it back clears that. */
export const TASK_STATUSES = ['todo', 'doing', 'done'] as const;
const status = z.enum(TASK_STATUSES);
const title = () => z.string().trim().min(1, 'Enter a title').max(200);

/** Open projects, by name. */
export const listProjects = sessionContract('GET', '/tasks/projects', 'tasks:read', {
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), name: z.string() })) }),
});

/** A new project, owned by whoever makes it (ADR-012 §3). project_taken: an open one has this name, whatever its case. */
export const addProject = sessionContract('POST', '/tasks/projects', 'tasks:allocate', {
  input: z.object({ name: z.string().trim().min(1, 'Enter a name').max(120) }),
  output: z.object({ id: idString() }), errors: ['project_taken'],
});

/** A project closed: it takes no new tasks, its name is free again, its tasks stay. Closing a closed one changes nothing. */
export const closeProject = sessionContract('POST', '/tasks/projects/:id/close', 'tasks:allocate', {
  input: z.object({ id: idString() }),
  output: z.object({}),
});

/** A project handed to another person: only tasks:allocate does it, and being its owner grants nothing (ADR-012 §3). */
export const setProjectOwner = sessionContract('POST', '/tasks/projects/:id/owner', 'tasks:allocate', {
  input: z.object({ id: idString(), owner: idString() }),
  output: z.object({}), errors: ['unknown_person'],
});

/** A project's tasks in one column, newest first; only the principal's own at `own` scope. */
export const listTasks = sessionContract('GET', '/tasks', 'tasks:read', {
  input: listInput(z.object({ project: idString(), status })),
  output: listOf(z.object({ id: idString(), title: z.string(), status, owner: principalOut.nullable(), dueOn: dateString().nullable() })),
});

/** A new task on a project, in To do: the maker's own, or (for a holder of tasks:allocate) unallocated, for the pool.
 * `owner` names who it's for: the maker, or another person (tasks:allocate, else `not_own_task`; they must hold tasks:read,
 * else `unknown_person`). Left out: unallocated for a holder of tasks:allocate, else the maker's. */
export const addTask = sessionContract('POST', '/tasks', 'tasks:write', {
  input: z.object({ project: idString(), title: title(), dueOn: dateString().optional(), owner: idString().optional() }),
  output: z.object({ id: idString() }), errors: ['unknown_project', 'project_closed', 'not_own_task', 'unknown_person'],
});

/** A task moved to another column. */
export const moveTask = sessionContract('POST', '/tasks/:id/move', 'tasks:write', {
  input: z.object({ id: idString(), status }),
  output: z.object({}),
});

/** A task allocated to a person. `from` is the owner the screen showed (null: none); task_taken when it's no longer
 * that, so of two people allocating one task at once only the first wins. */
export const allocateTask = sessionContract('POST', '/tasks/:id/allocate', 'tasks:allocate', {
  input: z.object({ id: idString(), from: idString().nullable(), to: idString() }),
  output: z.object({}), errors: ['task_taken', 'unknown_person'],
});

/** The people a task can go to: active users who hold tasks:read, by name. */
export const listTaskPeople = sessionContract('GET', '/tasks/people', 'tasks:allocate', {
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), displayName: z.string() })) }),
});
