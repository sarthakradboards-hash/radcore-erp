// lib-ops's route contracts (ADR-001 §6, §7a): declared once, shared by the API and the web app. Like every contract
// file it imports only zod and lib-common (D5), so the browser can load it. RAD-193 (M6-O2): projects and the task
// board. A task's owner is the person it's allocated to; none is "not allocated yet".
import { dateString, idString, listInput, listOf, moneyString, principalOut, sessionContract } from '@radcore/lib-common';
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
  output: z.object({}), errors: ['next_task_made'],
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

export const EVERY = ['daily', 'weekly', 'monthly'] as const;

const routine = z.object({ id: idString(), title: z.string(), assignee: idString(), assigneeName: z.string().nullable(),
  every: z.enum(EVERY), onDay: z.number().nullable(), startsOn: dateString(), active: z.boolean() });

/** Every routine, active first. Not paged: a business keeps tens of them. */
export const listRoutines = sessionContract('GET', '/ops/routines', 'routines:setup', { input: z.object({}),
  output: z.object({ items: z.array(routine) }) });

/** The active people a routine may be given to: those who see tasks. */
export const listRoutineHolders = sessionContract('GET', '/ops/routines/holders', 'routines:setup', { input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), displayName: z.string() })) }) });

/** A routine: `onDay` is the ISO weekday (1 Monday … 7 Sunday) for weekly and the day of the month for monthly, which
 * falls on a short month's last day; daily has none. */
export const addRoutine = sessionContract('POST', '/ops/routines', 'routines:setup', {
  input: z.object({ title: z.string().trim().min(1, 'Enter what is to be done').max(200), assignee: idString(),
    every: z.enum(EVERY), onDay: z.number().int().nullable(), startsOn: dateString() })
    .refine((r) => (r.every === 'daily' ? r.onDay === null : r.onDay !== null && r.onDay >= 1 && r.onDay <= (r.every === 'weekly' ? 7 : 31)),
      { path: ['onDay'], error: 'Choose the day' }),
  output: z.object({ id: idString() }), errors: ['unknown_person'],
});

/** Pauses or resumes a routine; its past tasks stay. */
export const setRoutineActive = sessionContract('PATCH', '/ops/routines/:id', 'routines:setup', {
  input: z.object({ id: idString(), active: z.boolean() }), output: z.object({}),
});

/** The signed-in person's open tasks, oldest due first; `overdue` is worked out when it's read. */
export const myWork = sessionContract('GET', '/my-work', 'tasks:read', { input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), title: z.string(), status: z.enum(['todo', 'doing', 'done']),
    dueOn: dateString().nullable(), overdue: z.boolean() })) }) });

/** Ticks a task done, with a note if the person wrote one (kept on the task). Ticking one already done is not an error;
 * ticking a maintenance visit makes the next one in the same save (ADR-012 §5). */
export const tickTask = sessionContract('POST', '/tasks/:id/done', 'tasks:write', {
  input: z.object({ id: idString(), note: z.string().trim().max(500).optional() }),
  output: z.object({}) });

// Assets and maintenance (RAD-210, ADR-012 §5). `place` is text and `holder` a person, since lib-ops reads no other module.
export const UNITS = ['days', 'weeks', 'months'] as const;
const text = (max: number) => z.string().trim().max(max).nullable();
const assetFields = { name: z.string().trim().min(1, 'Enter a name').max(100), serial: text(60), place: text(120),
  boughtOn: dateString().nullable(), value: moneyString().nullable(), holder: idString().nullable() };

/** Every asset, active first. Not paged: a business keeps tens of them. `value` is what the register says, not `cost()`. */
export const listAssets = sessionContract('GET', '/ops/assets', 'assets:setup', { input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), ...assetFields, holderName: z.string().nullable(), active: z.boolean() })) }) });

/** The active people an asset may be held by. */
export const listAssetPeople = sessionContract('GET', '/ops/assets/people', 'assets:setup', { input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), displayName: z.string() })) }) });

export const addAsset = sessionContract('POST', '/ops/assets', 'assets:setup', { input: z.object(assetFields),
  output: z.object({ id: idString() }), errors: ['unknown_person'] });

/** Saves the whole form again; `active` off retires the asset (its plans make no next visit). */
export const changeAsset = sessionContract('PATCH', '/ops/assets/:id', 'assets:setup', {
  input: z.object({ id: idString(), ...assetFields, active: z.boolean() }), output: z.object({}), errors: ['unknown_person'] });

/** An asset's plans with the open visit's date; `overdue` is worked out when read. */
export const listPlans = sessionContract('GET', '/ops/assets/:id/plans', 'assets:setup', { input: z.object({ id: idString() }),
  output: z.object({ items: z.array(z.object({ id: idString(), title: z.string(), every: z.number(), unit: z.enum(UNITS),
    assignee: idString(), assigneeName: z.string().nullable(), active: z.boolean(), nextDue: dateString().nullable(), overdue: z.boolean() })) }) });

/** A plan on an asset: its first visit is made now, due `startsOn`; each later one falls `every` units after the day the
 * last was done. asset_off: a retired asset takes no plans. */
export const addPlan = sessionContract('POST', '/ops/assets/:id/plans', 'assets:setup', {
  input: z.object({ id: idString(), title: z.string().trim().min(1, 'Enter what is to be done').max(90),
    every: z.number().int().min(1).max(999), unit: z.enum(UNITS), assignee: idString(), startsOn: dateString() }),
  output: z.object({ id: idString() }), errors: ['unknown_person', 'asset_off'] });

/** Switches a plan off (no next visit; the open one stays) or on (makes a visit due today if none is open). */
export const setPlanActive = sessionContract('PATCH', '/ops/plans/:id', 'assets:setup', {
  input: z.object({ id: idString(), active: z.boolean() }), output: z.object({}), errors: ['asset_off'] });
