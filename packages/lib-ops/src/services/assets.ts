// Assets and maintenance (RAD-210, ADR-012 §5).
// - A plan has one open task at a time (ux_tasks_maintenance_open). Adding a plan makes its first; ticking a visit done makes
//   the next in the same save, due the day it was done plus the interval, so no job is needed and a late visit moves every
//   later one. Reading a screen makes nothing (RC-177).
// - Locks are taken asset, then plan, then task, everywhere (ADR-012 §5): a tick or board move of a visit takes its plan first
//   (`holdPlanOf`), then the task, so it can't deadlock with a switch-on, which holds the plan and waits on the task's index.
import { assets, maintenancePlans, opsTx, tasks } from '@radcore/db/ops';
import type { In, Out } from '@radcore/lib-common';
import { AppError, type Ctx, found, insertOne, isActiveUser, listScope, peopleHolding, principalsOf, today } from '@radcore/lib-platform';
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import type { addAsset, addPlan, changeAsset, listAssetPeople, listAssets, listPlans, setPlanActive } from '../contract.ts';
import { nextDue } from '../schedule.ts';

const unknownPerson = (path: string) => new AppError('unknown_person', 'There is no such person',
  [{ path: [path], code: 'unknown', message: 'Choose a person' }]);
const mayTake = async (ctx: Ctx, person: string) => (await peopleHolding(ctx, 'tasks:read')).some((p) => p.id === person);

/** GET /ops/assets (assets:setup). */
export async function assetList(ctx: Ctx): Promise<Out<typeof listAssets>> {
  const rows = await opsTx(ctx).select().from(assets).orderBy(desc(assets.active), asc(assets.name), asc(assets.id));
  const name = await principalsOf(ctx, rows.flatMap((r) => (r.holder === null ? [] : [r.holder])));
  return { items: rows.map((r) => ({ id: r.id, name: r.name, serial: r.serial, place: r.place, boughtOn: r.boughtOn, value: r.value as Out<typeof listAssets>['items'][number]['value'],
    holder: r.holder === null ? null : name(r.holder).id, holderName: r.holder === null ? null : name(r.holder).displayName, active: r.active })) };
}

/** GET /ops/assets/people (assets:setup). */
export async function assetPeople(ctx: Ctx): Promise<Out<typeof listAssetPeople>> {
  return { items: await peopleHolding(ctx, 'tasks:read') };
}

async function checkHolder(ctx: Ctx, holder: string | null) {
  if (holder !== null && !(await mayTake(ctx, holder))) throw unknownPerson('holder');
}

/** POST /ops/assets (assets:setup). */
export async function assetAdd(ctx: Ctx, { holder, ...input }: In<typeof addAsset>): Promise<Out<typeof addAsset>> {
  await checkHolder(ctx, holder);
  return insertOne(opsTx(ctx).insert(assets).values({ ...input, holder: holder === null ? null : `user:${holder}` }).returning({ id: assets.id }));
}

/** PATCH /ops/assets/:id (assets:setup). */
export async function assetChange(ctx: Ctx, { id, holder, ...input }: In<typeof changeAsset>): Promise<Out<typeof changeAsset>> {
  await checkHolder(ctx, holder);
  await found(opsTx(ctx).update(assets).set({ ...input, holder: holder === null ? null : `user:${holder}` }).where(eq(assets.id, id)).returning({ id: assets.id }),
    'There is no such asset');
  return {};
}

/** GET /ops/assets/:id/plans (assets:setup). */
export async function planList(ctx: Ctx, { id }: In<typeof listPlans>): Promise<Out<typeof listPlans>> {
  const tx = opsTx(ctx);
  await found(tx.select({ id: assets.id }).from(assets).where(eq(assets.id, id)), 'There is no such asset');
  const rows = await tx.select({ id: maintenancePlans.id, title: maintenancePlans.title, every: maintenancePlans.every, unit: maintenancePlans.unit,
    assignee: maintenancePlans.assignee, active: maintenancePlans.active, dueOn: tasks.dueOn })
    .from(maintenancePlans).leftJoin(tasks, and(eq(tasks.maintenanceId, maintenancePlans.id), ne(tasks.status, 'done'), listScope(ctx, 'tasks:read', tasks.owner)))
    .where(eq(maintenancePlans.assetId, id)).orderBy(desc(maintenancePlans.active), asc(maintenancePlans.title), asc(maintenancePlans.id));
  const name = await principalsOf(ctx, rows.map((r) => r.assignee));
  const on = today();
  return { items: rows.map((r) => ({ id: r.id, title: r.title, every: r.every, unit: r.unit as 'days', assignee: name(r.assignee).id,
    assigneeName: name(r.assignee).displayName, active: r.active, nextDue: r.dueOn, overdue: r.dueOn !== null && r.dueOn < on })) };
}

/** A visit for the plan, due `dueOn`: its person's, or nobody's (so an allocator sees it) when their sign-in is off. */
async function makeVisit(ctx: Ctx, plan: { id: string; title: string; assignee: string; assetName: string }, dueOn: string): Promise<void> {
  const owner = (await isActiveUser(ctx, plan.assignee.slice('user:'.length))) ? plan.assignee : null;
  // Do nothing if the plan has an open one already (ux_tasks_maintenance_open), so a repeat switch-on adds none.
  await opsTx(ctx).insert(tasks).values({ title: `${plan.title} — ${plan.assetName}`, owner, dueOn, maintenanceId: plan.id }).onConflictDoNothing();
}

/** POST /ops/assets/:id/plans (assets:setup): the plan and its first visit, together. */
export async function planAdd(ctx: Ctx, input: In<typeof addPlan>): Promise<Out<typeof addPlan>> {
  if (!(await mayTake(ctx, input.assignee))) throw unknownPerson('assignee');
  const tx = opsTx(ctx);
  const asset = await found(tx.select({ name: assets.name, active: assets.active }).from(assets).where(eq(assets.id, input.id)).for('share'), 'There is no such asset');
  if (!asset.active) throw new AppError('asset_off', 'This asset is retired, so it takes no plans');
  const assignee = `user:${input.assignee}`;
  const { id } = await insertOne(tx.insert(maintenancePlans).values({ assetId: input.id, title: input.title, every: input.every, unit: input.unit, assignee })
    .returning({ id: maintenancePlans.id }));
  await makeVisit(ctx, { id, title: input.title, assignee, assetName: asset.name }, input.startsOn);
  return { id };
}

/** The plan with its asset, its row taken first (a join's FOR UPDATE can't name a schema-qualified table). */
async function lockedPlan(ctx: Ctx, id: string) {
  const tx = opsTx(ctx);
  await tx.select({ id: maintenancePlans.id }).from(maintenancePlans).where(eq(maintenancePlans.id, id)).for('update');
  const [plan] = await tx.select({ id: maintenancePlans.id, title: maintenancePlans.title, assignee: maintenancePlans.assignee, every: maintenancePlans.every,
    unit: maintenancePlans.unit, active: maintenancePlans.active, assetName: assets.name, assetActive: assets.active })
    .from(maintenancePlans).innerJoin(assets, eq(assets.id, maintenancePlans.assetId)).where(eq(maintenancePlans.id, id));
  return plan;
}

/** Takes the plan of a task's visit, if it is one, before the caller locks the task. The task's plan never changes, so it can be
 * read without a lock; the caller then reads the task again under its own lock. */
export async function holdPlanOf(ctx: Ctx, taskId: string): Promise<void> {
  // Only the plan's id is read, and only for a person who may move tasks at all; the caller judges the task itself under its lock.
  if (!ctx.can('tasks:write') && !ctx.can('tasks:allocate')) return;
  const [task] = await opsTx(ctx).select({ plan: tasks.maintenanceId }).from(tasks).where(eq(tasks.id, taskId));
  if (task?.plan != null) await opsTx(ctx).select({ id: maintenancePlans.id }).from(maintenancePlans).where(eq(maintenancePlans.id, task.plan)).for('update');
}

/** PATCH /ops/plans/:id (assets:setup). Off: the open visit stays, and none follows it. On: a visit due today if none is open. */
export async function planActive(ctx: Ctx, { id, active }: In<typeof setPlanActive>): Promise<Out<typeof setPlanActive>> {
  const tx = opsTx(ctx);
  const plan = await lockedPlan(ctx, id);
  if (plan === undefined) throw new AppError('not_found', 'There is no such plan');
  if (active && !plan.assetActive) throw new AppError('asset_off', 'This asset is retired, so its plans stay off');
  await tx.update(maintenancePlans).set({ active }).where(eq(maintenancePlans.id, id));
  if (!active) return {};
  await makeVisit(ctx, plan, today());
  return {};
}

/** Makes the next visit once one is done, counted from `doneOn` (the caller has just stamped its task done, holding its row).
 * Nothing follows a plan or asset switched off. */
export async function nextVisit(ctx: Ctx, planId: string, doneOn: string): Promise<void> {
  const plan = await lockedPlan(ctx, planId);
  if (plan === undefined || !plan.active || !plan.assetActive) return;
  await makeVisit(ctx, plan, nextDue(doneOn, plan.every, plan.unit as 'days'));
}
