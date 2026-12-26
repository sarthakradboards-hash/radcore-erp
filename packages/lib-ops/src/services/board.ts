// Projects and the task board (M6-O2, RAD-193; the architect's 5 Dec ruling).
// - Who sees whose tasks is tasks:read's scope (E7), and with tasks:allocate the unallocated ones too, in each reading
//   function itself so E7 sees it.
// - Allocation is a compare-and-set on the owner the caller saw: of two people allocating one task at once, the second
//   changes no row and is told task_taken. A board move takes the task's row first, so two moves take turns.
import { after, opsTx, projects, tasks } from '@radcore/db/ops';
import { type In, type Out } from '@radcore/lib-common';
import {
  AppError, type Ctx, cursorOf, found, listScope, MOMENT_PAGE_KEY, pageRows, peopleHolding, principalId, principalsOf, today,
} from '@radcore/lib-platform';
import { and, asc, desc, eq, isNull, or, type SQL } from 'drizzle-orm';
import { holdPlanOf, nextVisit } from './assets.ts';
import type { addProject, closeProject, setProjectOwner, addTask, allocateTask, listProjects, listTaskPeople, listTasks, moveTask, TASK_STATUSES } from '../contract.ts';

type Status = (typeof TASK_STATUSES)[number];

/** A list's scope, widened to the unallocated tasks for a holder of tasks:allocate; every task (undefined) stays so. */
const unallocatedToo = (ctx: Ctx, scope: SQL | undefined) =>
  scope === undefined || !ctx.can('tasks:allocate') ? scope : or(scope, isNull(tasks.owner));

/** GET /tasks/projects (tasks:read). */
export async function openProjects(ctx: Ctx): Promise<Out<typeof listProjects>> {
  return { items: await opsTx(ctx).select({ id: projects.id, name: projects.name }).from(projects)
    .where(isNull(projects.closedAt)).orderBy(asc(projects.nameKey)) };
}

/** POST /tasks/projects (tasks:allocate). ux_projects_open_name's refusal is project_taken, so nothing here races. */
export async function newProject(ctx: Ctx, { name }: In<typeof addProject>): Promise<Out<typeof addProject>> {
  try {
    const [row] = await opsTx(ctx).insert(projects).values({ name, owner: principalId(ctx.principal) }).returning({ id: projects.id });
    if (row === undefined) throw new Error('the insert returned no row');
    return row;
  } catch (e) {
    if ((e as { cause?: { constraint?: string } }).cause?.constraint !== 'ux_projects_open_name') throw e;
    throw new AppError('project_taken', 'An open project already has this name',
      [{ path: ['name'], code: 'taken', message: 'Choose another name' }]);
  }
}

/** POST /tasks/projects/:id/close (tasks:allocate). */
export async function endProject(ctx: Ctx, { id }: In<typeof closeProject>): Promise<Out<typeof closeProject>> {
  const tx = opsTx(ctx);
  await found(tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for('update'), 'There is no such project');
  await tx.update(projects).set({ closedAt: new Date().toISOString() }).where(and(eq(projects.id, id), isNull(projects.closedAt)));
  return {};
}

/** POST /tasks/projects/:id/owner (tasks:allocate): to an active person who may see tasks. */
export async function handProject(ctx: Ctx, { id, owner }: In<typeof setProjectOwner>): Promise<Out<typeof setProjectOwner>> {
  if (!(await peopleHolding(ctx, 'tasks:read')).some((p) => p.id === owner)) {
    throw new AppError('unknown_person', 'This person cannot take projects', [{ path: ['owner'], code: 'unknown', message: 'Choose someone else' }]);
  }
  await found(opsTx(ctx).update(projects).set({ owner: `user:${owner}` }).where(eq(projects.id, id)).returning({ id: projects.id }), 'There is no such project');
  return {};
}

/** GET /tasks (tasks:read): one column of a project's board, newest first, a page at a time. */
export async function boardColumn(ctx: Ctx, input: In<typeof listTasks>): Promise<Out<typeof listTasks>> {
  const key = cursorOf(MOMENT_PAGE_KEY, input.after);
  const rows = await opsTx(ctx).select({ id: tasks.id, title: tasks.title, status: tasks.status, owner: tasks.owner, dueOn: tasks.dueOn,
    createdAt: tasks.createdAt }).from(tasks).where(and(
    eq(tasks.projectId, input.filter.project), eq(tasks.status, input.filter.status),
    unallocatedToo(ctx, listScope(ctx, 'tasks:read', tasks.owner)),
    after([tasks.createdAt, tasks.id], key && [key.at, key.id], 'desc'),
  )).orderBy(desc(tasks.createdAt), desc(tasks.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ at: r.createdAt, id: r.id }));
  const who = await principalsOf(ctx, page.flatMap((r) => (r.owner === null ? [] : [r.owner])));
  return { items: page.map((r) => ({ id: r.id, title: r.title, dueOn: r.dueOn, status: r.status as Status, owner: r.owner === null ? null : who(r.owner) })), next };
}

/** POST /tasks (tasks:write): in To do on an open project. A holder of tasks:allocate leaves it unallocated, for the
 * pool; anyone else owns what they add, so it stays in their sight. */
export async function newTask(ctx: Ctx, input: In<typeof addTask>): Promise<Out<typeof addTask>> {
  const tx = opsTx(ctx);
  // Shared, so a project can't close under a task being added to it.
  const [project] = await tx.select({ closedAt: projects.closedAt }).from(projects).where(eq(projects.id, input.project)).for('share');
  if (project === undefined) throw new AppError('unknown_project', 'There is no such project');
  if (project.closedAt !== null) throw new AppError('project_closed', 'This project is closed');
  const me = principalId(ctx.principal);
  const who = input.owner === undefined ? undefined : `user:${input.owner}`;
  if (who !== undefined && who !== me) {
    if (!ctx.can('tasks:allocate')) throw new AppError('not_own_task', 'Only someone who allocates tasks can add one for another person');
    if (!(await peopleHolding(ctx, 'tasks:read')).some((p) => p.id === input.owner)) {
      throw new AppError('unknown_person', 'This person cannot take tasks', [{ path: ['owner'], code: 'unknown', message: 'Choose someone else' }]);
    }
  }
  const owner = who ?? (ctx.can('tasks:allocate') ? null : me);
  const [row] = await tx.insert(tasks).values({ projectId: input.project, title: input.title, dueOn: input.dueOn ?? null, owner })
    .returning({ id: tasks.id });
  if (row === undefined) throw new Error('the insert returned no row');
  return row;
}

/** POST /tasks/:id/move (tasks:write): to done stamps when and by whom; out of done clears both. */
export async function moveOnBoard(ctx: Ctx, { id, status }: In<typeof moveTask>): Promise<Out<typeof moveTask>> {
  const tx = opsTx(ctx);
  await holdPlanOf(ctx, id); // plan before task (ADR-012 §5)
  const task = await found(tx.select({ owner: tasks.owner, status: tasks.status, maintenanceId: tasks.maintenanceId }).from(tasks).where(eq(tasks.id, id)).for('update'), 'There is no such task');
  // An unallocated task is moved by whoever may write all tasks, or holds the pool (tasks:allocate).
  if (!(ctx.can('tasks:write', { owner: task.owner ?? '' }) || (task.owner === null && ctx.can('tasks:allocate')))) {
    throw new AppError('not_found', 'There is no such task');
  }
  if (task.status === status) return {}; // done to done keeps who finished it and when
  // A visit's next one exists once it's done (ADR-012 §5): put a mistake right on that one instead.
  if (task.maintenanceId !== null && task.status === 'done') throw new AppError('next_task_made', 'This visit is done, so it can’t be reopened; if a next one was made, change that one instead');
  const done = status === 'done' ? { doneAt: new Date().toISOString(), doneBy: principalId(ctx.principal) } : { doneAt: null, doneBy: null };
  await tx.update(tasks).set({ status, ...done }).where(eq(tasks.id, id));
  if (task.maintenanceId !== null && status === 'done') await nextVisit(ctx, task.maintenanceId, today());
  return {};
}

/** POST /tasks/:id/allocate (tasks:allocate): only while its owner is still `from`. */
export async function allocate(ctx: Ctx, { id, from, to }: In<typeof allocateTask>): Promise<Out<typeof allocateTask>> {
  if (!(await peopleHolding(ctx, 'tasks:read')).some((p) => p.id === to)) {
    throw new AppError('unknown_person', 'This person can\'t take tasks', [{ path: ['to'], code: 'unknown', message: 'Choose someone else' }]);
  }
  const tx = opsTx(ctx);
  const [won] = await tx.update(tasks).set({ owner: `user:${to}` })
    .where(and(eq(tasks.id, id), from === null ? isNull(tasks.owner) : eq(tasks.owner, `user:${from}`))).returning({ id: tasks.id });
  if (won === undefined) {
    await found(tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id, id), listScope(ctx, 'tasks:read', tasks.owner))), 'There is no such task');
    throw new AppError('task_taken', 'Someone else allocated this task first');
  }
  return {};
}

/** GET /tasks/people (tasks:allocate). */
export async function taskPeople(ctx: Ctx): Promise<Out<typeof listTaskPeople>> {
  return { items: await peopleHolding(ctx, 'tasks:read') };
}
