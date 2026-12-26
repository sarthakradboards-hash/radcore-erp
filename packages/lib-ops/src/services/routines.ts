// Routines and My work (RAD-192; the architect's ruling of 5 Dec on the ticket).
// - A task is made only by the daily job, never by reading a screen (RC-177). Its unique (routine_id, due_on) makes a
//   rerun or a retry add nothing, so no one gets a task twice.
// - A routine whose person's sign-in is off makes its task unallocated, for whoever holds tasks:allocate (RAD-193).
// - A day the job missed is not made up for: the next run makes only its own day's tasks.
import { opsTx, routines, tasks } from '@radcore/db/ops';
import type { In, Out } from '@radcore/lib-common';
import { AppError, type Ctx, isActiveUser, type JobContract, peopleHolding, principalId, principalsOf, today } from '@radcore/lib-platform';
import { and, asc, desc, eq, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { addRoutine, listRoutineHolders, listRoutines, myWork, setRoutineActive, tickTask } from '../contract.ts';
import { isDue } from '../schedule.ts';
import { holdPlanOf, nextVisit } from './assets.ts';

/** GET /ops/routines (routines:setup). */
export async function routineList(ctx: Ctx): Promise<Out<typeof listRoutines>> {
  const rows = await opsTx(ctx).select().from(routines).orderBy(desc(routines.active), asc(routines.title), asc(routines.id));
  const name = await principalsOf(ctx, rows.map((r) => r.assignee));
  return { items: rows.map((r) => ({ id: r.id, title: r.title, assignee: name(r.assignee).id, assigneeName: name(r.assignee).displayName,
    every: r.every as 'daily', onDay: r.onDay, startsOn: r.startsOn, active: r.active })) };
}

/** GET /ops/routines/holders (routines:setup). */
export async function routineHolders(ctx: Ctx): Promise<Out<typeof listRoutineHolders>> {
  return { items: await peopleHolding(ctx, 'tasks:read') };
}

/** POST /ops/routines (routines:setup). */
export async function routineAdd(ctx: Ctx, input: In<typeof addRoutine>): Promise<Out<typeof addRoutine>> {
  // The picker's own list: an active person who sees tasks, else the routine would make tasks they can't see.
  if (!(await peopleHolding(ctx, 'tasks:read')).some((p) => p.id === input.assignee)) {
    throw new AppError('unknown_person', 'There is no such person', [{ path: ['assignee'], code: 'unknown', message: 'Choose a person' }]);
  }
  const [row] = await opsTx(ctx).insert(routines).values({ title: input.title, assignee: `user:${input.assignee}`, every: input.every,
    onDay: input.onDay, startsOn: input.startsOn }).returning({ id: routines.id });
  if (row === undefined) throw new Error('the insert returned no row');
  return { id: row.id };
}

/** PATCH /ops/routines/:id (routines:setup). */
export async function routineActive(ctx: Ctx, { id, active }: In<typeof setRoutineActive>): Promise<Out<typeof setRoutineActive>> {
  const done = await opsTx(ctx).update(routines).set({ active }).where(eq(routines.id, id)).returning({ id: routines.id });
  if (done.length === 0) throw new AppError('not_found', 'There is no such routine');
  return {};
}

/** GET /my-work (tasks:read): the person's own open tasks, even for a role that sees every task. */
export async function myOpenTasks(ctx: Ctx): Promise<Out<typeof myWork>> {
  ctx.see('tasks:read', { owner: principalId(ctx.principal) });
  const on = today();
  // shortcut: unpaged and capped at 200, as one person's open tasks are a few; page it if a role ever holds hundreds.
  const rows = await opsTx(ctx).select({ id: tasks.id, title: tasks.title, status: tasks.status, dueOn: tasks.dueOn }).from(tasks)
    .where(and(eq(tasks.owner, principalId(ctx.principal)), ne(tasks.status, 'done')))
    .orderBy(asc(tasks.dueOn), asc(tasks.createdAt), asc(tasks.id)).limit(200);
  return { items: rows.map((r) => ({ id: r.id, title: r.title, status: r.status as 'todo', dueOn: r.dueOn,
    overdue: r.dueOn !== null && r.dueOn < on })) };
}

/** POST /tasks/:id/done (tasks:write): the task's row is locked first, so two ticks take turns. */
export async function tick(ctx: Ctx, { id, note }: In<typeof tickTask>): Promise<Out<typeof tickTask>> {
  const tx = opsTx(ctx);
  await holdPlanOf(ctx, id); // plan before task (ADR-012 §5)
  const [task] = await tx.select({ owner: tasks.owner, status: tasks.status, maintenanceId: tasks.maintenanceId }).from(tasks).where(eq(tasks.id, id)).for('update');
  // A task out of the person's scope answers as no such task (RAD-7). One no one owns is for tasks:allocate to hand out.
  if (task === undefined || task.owner === null) throw new AppError('not_found', 'There is no such task');
  ctx.see('tasks:write', { owner: task.owner });
  if (task.status !== 'done') {
    await tx.update(tasks).set({ status: 'done', doneAt: new Date().toISOString(), doneBy: principalId(ctx.principal), doneNote: note === undefined || note === '' ? null : note }).where(eq(tasks.id, id));
    if (task.maintenanceId !== null) await nextVisit(ctx, task.maintenanceId, today());
  }
  return {};
}

/** Each morning at 00:05 India time, today's task for every active routine due today. */
export const routineTasksJob: JobContract<object | null> = {
  name: 'ops.routine-tasks',
  principal: { kind: 'system', name: 'routine-tasks', permissions: ['tasks:write'] },
  input: z.strictObject({}).nullable(),
  // 18:35 UTC the day before is 00:05 in India.
  every: '35 18 * * *',
  oneAtATime: true,
};

export async function makeRoutineTasks(ctx: Ctx): Promise<void> {
  const tx = opsTx(ctx);
  const on = today();
  const active = await tx.select().from(routines).where(eq(routines.active, true));
  for (const r of active) {
    if (!isDue({ every: r.every as 'daily', onDay: r.onDay, startsOn: r.startsOn }, on)) continue;
    const owner = await isActiveUser(ctx, r.assignee.slice('user:'.length)) ? r.assignee : null;
    await tx.insert(tasks).values({ title: r.title, owner, dueOn: on, routineId: r.id }).onConflictDoNothing();
  }
}

/** Each night after the sign-ins that ended: an open task held by someone whose sign-in is off becomes unallocated, which flags it
 * for whoever holds tasks:allocate (ADR-014 §10, RAD-219); their routines are paused. Idempotent. */
export const releaseLeaverTasksJob: JobContract<object | null> = {
  name: 'ops.release-leaver-tasks',
  principal: { kind: 'system', name: 'release-leaver-tasks', permissions: ['tasks:write'] },
  input: z.strictObject({}).nullable(),
  every: '10 19 * * *',
  oneAtATime: true,
};

export async function releaseLeaverTasks(ctx: Ctx): Promise<void> {
  if (!ctx.can('tasks:write')) return; // the job's own key: it reaches every task
  const tx = opsTx(ctx);
  const held = await tx.select({ owner: tasks.owner }).from(tasks).where(and(isNotNull(tasks.owner), ne(tasks.status, 'done')));
  const routined = await tx.select({ owner: routines.assignee }).from(routines).where(eq(routines.active, true));
  for (const owner of new Set([...held, ...routined].flatMap((r) => (r.owner === null ? [] : [r.owner])))) {
    if (await isActiveUser(ctx, owner.slice('user:'.length))) continue;
    await tx.update(tasks).set({ owner: null }).where(and(eq(tasks.owner, owner), ne(tasks.status, 'done')));
    await tx.update(routines).set({ active: false }).where(and(eq(routines.assignee, owner), eq(routines.active, true)));
  }
}
