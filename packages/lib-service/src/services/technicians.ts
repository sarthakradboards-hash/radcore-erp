// Technicians, the round robin and the new-job alarm (ADR-011 §5, §9, §11; W3, RAD-182). A received job goes to the
// next active technician set up for its product type, in turn by user id; with none, it waits unassigned for the
// service head. A reassignment names its reason, and is flagged when the rules wouldn't have made it. A technician's
// new job rings until they say "Got it" (audited on the job); a reassignment moves the alarm with the job.
import { assignmentTurns, jobEvents, jobs, productTypes, serviceTx, technicians, technicianSkills } from '@radcore/db/service';
import type { In, Out } from '@radcore/lib-common';
import {
  AppError, type Ctx, defineNotification, found, holdsKey, isActiveUser, type JobContract, listScope, notify, peopleHolding, principalId, principalsOf,
} from '@radcore/lib-platform';
import { itemLabels } from '@radcore/lib-stock';
import { z } from 'zod';
import { and, asc, count, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import {
  type ackJobAlarm, type getJobAlarm, type getTechnicians, OPEN_JOB_STATUSES, type putTechnician, type reassignJob, type removeTechnician,
} from '../contract.ts';

// A received job still open: every open status but a counter form's.
const RECEIVED = OPEN_JOB_STATUSES.filter((s) => s !== 'at_counter');
const userOf = (key: string | null) => (key?.startsWith('user:') === true ? key.slice(5) : null);

/** The new-job alarm's notification: the bell shows it, and phones are pushed it (the Service No only). */
const jobAssigned = defineNotification('service.job_assigned', {
  table: 'jobs', label: 'A job was given to you',
  async describe(ctx, ids) {
    const rows = await serviceTx(ctx).select({ id: jobs.id, number: jobs.number }).from(jobs)
      .where(and(inArray(jobs.id, [...ids]), listScope(ctx, 'jobs:read', jobs.technicianId)));
    return new Map(rows.map((r) => [r.id, `New job ${r.number ?? ''}`]));
  },
});

/** Gives a job to a person: its alarm rings for them, and stops for whoever had it. */
async function giveJob(ctx: Ctx, jobId: string, userId: string) {
  await serviceTx(ctx).update(jobs).set({ technicianId: `user:${userId}`, technicianSeenAt: null }).where(eq(jobs.id, jobId));
}

/** The bell, and the phone push once this save commits: the Service No alone (the architect). The number is drawn last at intake, so this is called after it. */
export async function alertTechnician(ctx: Ctx, userId: string, jobId: string, number: string) {
  await notify(ctx, jobAssigned, { to: userId, recordId: jobId, push: number });
}

/**
 * The round robin, for a job just received and so already locked: the type's turn is taken next (ADR-011 §9), then
 * its technicians are held, so one being removed waits and then finds this job. The next after the last one given a
 * job, by user id, among the active ones set up for the type whose role works jobs; none leaves the job unassigned.
 */
export async function assignNext(ctx: Ctx, jobId: string, productTypeId: string): Promise<string | null> {
  const tx = serviceTx(ctx);
  await tx.insert(assignmentTurns).values({ productTypeId }).onConflictDoNothing();
  const [turn] = await tx.select({ last: assignmentTurns.lastUserId }).from(assignmentTurns)
    .where(eq(assignmentTurns.productTypeId, productTypeId)).for('update');
  const active = await tx.select({ userId: technicians.userId }).from(technicians).where(eq(technicians.active, true))
    .orderBy(asc(technicians.userId)).for('share');
  const skills = await tx.select({ userId: technicianSkills.userId }).from(technicianSkills).where(eq(technicianSkills.productTypeId, productTypeId));
  const skilled = active.filter((a) => skills.some((k) => k.userId === a.userId));
  const able = new Set((await peopleHolding(ctx, 'jobs:work')).map((p) => p.id));
  const ids = skilled.map((s) => s.userId).filter((id) => able.has(id));
  const last = turn?.last ?? null;
  const next = (last === null ? undefined : ids.find((id) => id > last)) ?? ids[0];
  if (next === undefined) return null;
  await tx.update(assignmentTurns).set({ lastUserId: next }).where(eq(assignmentTurns.productTypeId, productTypeId));
  await giveJob(ctx, jobId, next);
  return next;
}

/** GET /service/technicians. */
export async function technicianSetup(ctx: Ctx): Promise<Out<typeof getTechnicians>> {
  const tx = serviceTx(ctx);
  const rows = await tx.select().from(technicians);
  const skills = await tx.select().from(technicianSkills);
  const open = and(inArray(jobs.status, RECEIVED), listScope(ctx, 'jobs:read', jobs.technicianId));
  const counts = await tx.select({ technicianId: jobs.technicianId, n: count() }).from(jobs).where(open).groupBy(jobs.technicianId);
  // shortcut: the 500 oldest open jobs, far past a workshop's; page it if a desk ever holds more.
  const list = await tx.select({ id: jobs.id, number: jobs.number, status: jobs.status, itemId: jobs.itemId, modelText: jobs.modelText,
    productTypeId: jobs.productTypeId, technicianId: jobs.technicianId }).from(jobs).where(open).orderBy(asc(jobs.createdAt), asc(jobs.id)).limit(500);
  const name = await principalsOf(ctx, rows.map((r) => `user:${r.userId}`));
  const models = await itemLabels(ctx, list.flatMap((j) => (j.itemId === null ? [] : [j.itemId])));
  const types = await tx.select({ id: productTypes.id, name: productTypes.name }).from(productTypes).where(eq(productTypes.active, true))
    .orderBy(asc(productTypes.nameKey));
  return {
    technicians: rows.map((r) => ({ userId: r.userId, name: name(`user:${r.userId}`).displayName ?? '', active: r.active,
      productTypeIds: skills.filter((s) => s.userId === r.userId).map((s) => s.productTypeId),
      openJobs: counts.find((c) => c.technicianId === `user:${r.userId}`)?.n ?? 0 })).toSorted((a, b) => a.name.localeCompare(b.name)),
    people: (await peopleHolding(ctx, 'jobs:work')).map((p) => ({ id: p.id, name: p.displayName })),
    types,
    jobs: list.map((j) => ({ id: j.id, number: j.number ?? '', status: j.status as (typeof RECEIVED)[number],
      model: models.get(j.itemId ?? '')?.name ?? j.modelText ?? '', productTypeId: j.productTypeId ?? '', technicianId: userOf(j.technicianId) })),
  };
}

const cannotWork = () => new AppError('cannot_work_jobs', 'That person’s role doesn’t work jobs',
  [{ path: ['userId'], code: 'cannot_work_jobs', message: 'Choose someone whose account is active and whose role works jobs' }]);

/** PUT /service/technicians/:userId: the technician's row is written (and so locked) before their types are rewritten. */
export async function setTechnician(ctx: Ctx, { userId, active, productTypeIds }: In<typeof putTechnician>): Promise<Out<typeof putTechnician>> {
  if (await holdsKey(ctx, userId, 'jobs:work') !== true) throw cannotWork();
  const tx = serviceTx(ctx);
  await tx.insert(technicians).values({ userId, active }).onConflictDoUpdate({ target: technicians.userId, set: { active } });
  await tx.delete(technicianSkills).where(eq(technicianSkills.userId, userId));
  const ids = [...new Set(productTypeIds)];
  if (ids.length > 0) await tx.insert(technicianSkills).values(ids.map((productTypeId) => ({ userId, productTypeId })));
  return {};
}

/** DELETE /service/technicians/:userId: refused while any received job is still open with them. */
export async function dropTechnician(ctx: Ctx, { userId }: In<typeof removeTechnician>): Promise<Out<typeof removeTechnician>> {
  const tx = serviceTx(ctx);
  await found(tx.select({ userId: technicians.userId }).from(technicians).where(eq(technicians.userId, userId)).for('update'),
    'There is no such technician');
  // jobs:assign reaches every job: a job hidden from the remover would still be left with no one.
  const [held] = !ctx.can('jobs:assign') ? [] : await tx.select({ n: count() }).from(jobs)
    .where(and(eq(jobs.technicianId, `user:${userId}`), inArray(jobs.status, RECEIVED)));
  if ((held?.n ?? 0) > 0) throw new AppError('has_open_jobs', `This technician has ${String(held?.n)} open jobs: reassign them first`);
  await tx.delete(technicians).where(eq(technicians.userId, userId));
  return {};
}

/** POST /jobs/:id/technician: the job is locked first (ADR-011 §9), so whether it is a move, which needs a reason, is
 * judged on the holder it has now. */
export async function reassign(ctx: Ctx, { id, userId, reason }: In<typeof reassignJob>): Promise<Out<typeof reassignJob>> {
  const tx = serviceTx(ctx);
  const job = await found(tx.select({ number: jobs.number, status: jobs.status, productTypeId: jobs.productTypeId, technicianId: jobs.technicianId }).from(jobs)
    .where(and(eq(jobs.id, id), listScope(ctx, 'jobs:read', jobs.technicianId))).for('update'), 'There is no such job');
  if (!RECEIVED.includes(job.status as (typeof RECEIVED)[number])) {
    throw new AppError('wrong_status', `This job is ${job.status.replaceAll('_', ' ')}, so it can’t be reassigned`);
  }
  if (job.technicianId === `user:${userId}`) throw new AppError('same_technician', 'The job is already with this person');
  if (job.technicianId !== null && reason === undefined) {
    throw new AppError('reason_needed', 'This job already has a technician: say why it is moving',
      [{ path: ['reason'], code: 'reason_needed', message: 'Say why, in your own words' }]);
  }
  if (await holdsKey(ctx, userId, 'jobs:work') !== true) throw cannotWork();
  const [skill] = await tx.select({ userId: technicians.userId }).from(technicians)
    .innerJoin(technicianSkills, and(eq(technicianSkills.userId, technicians.userId), eq(technicianSkills.productTypeId, job.productTypeId ?? '')))
    .where(and(eq(technicians.userId, userId), eq(technicians.active, true)));
  const outsideRules = skill === undefined;
  await giveJob(ctx, id, userId);
  await alertTechnician(ctx, userId, id, job.number ?? '');
  await tx.insert(jobEvents).values({ jobId: id, fromStatus: job.status, toStatus: job.status, reason: reason ?? null, technicianId: `user:${userId}`, outsideRules });
  return { outsideRules };
}

/** GET /jobs/alarm: the person's own received open jobs they haven't said "Got it" to. */
export async function jobAlarm(ctx: Ctx): Promise<Out<typeof getJobAlarm>> {
  const rows = await serviceTx(ctx).select({ id: jobs.id, number: jobs.number, itemId: jobs.itemId, modelText: jobs.modelText }).from(jobs)
    .where(and(eq(jobs.technicianId, principalId(ctx.principal)), isNull(jobs.technicianSeenAt), inArray(jobs.status, RECEIVED),
      listScope(ctx, 'jobs:read', jobs.technicianId)))
    .orderBy(asc(jobs.createdAt), asc(jobs.id));
  const models = await itemLabels(ctx, rows.flatMap((r) => (r.itemId === null ? [] : [r.itemId])));
  return { jobs: rows.map((r) => ({ id: r.id, number: r.number ?? '', model: models.get(r.itemId ?? '')?.name ?? r.modelText ?? '' })) };
}

/** POST /jobs/:id/seen: only the job's own technician stops its alarm; saying it twice changes nothing. */
export async function jobSeen(ctx: Ctx, { id }: In<typeof ackJobAlarm>): Promise<Out<typeof ackJobAlarm>> {
  const me = principalId(ctx.principal);
  await found(serviceTx(ctx).select({ id: jobs.id }).from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.technicianId, me), listScope(ctx, 'jobs:work', jobs.technicianId))), 'There is no such job');
  await serviceTx(ctx).update(jobs).set({ technicianSeenAt: new Date() }).where(and(eq(jobs.id, id), isNull(jobs.technicianSeenAt)));
  return {};
}

/** Each night after the sign-ins that ended: a received job held by someone whose sign-in is off is left unassigned, with its
 * move in the job's history, so the service head sees it waiting (ADR-014 §10, RAD-219). Idempotent. */
export const releaseLeaverJobsJob: JobContract<object | null> = {
  name: 'service.release-leaver-jobs',
  principal: { kind: 'system', name: 'release-leaver-jobs', permissions: ['jobs:assign'] },
  input: z.strictObject({}).nullable(),
  every: '15 19 * * *',
  oneAtATime: true,
};

export async function releaseLeaverJobs(ctx: Ctx): Promise<void> {
  if (!ctx.can('jobs:assign')) return; // the job's own key: it reaches every job
  const tx = serviceTx(ctx);
  const held = await tx.select({ id: jobs.id, status: jobs.status, technicianId: jobs.technicianId }).from(jobs)
    .where(and(inArray(jobs.status, RECEIVED), isNotNull(jobs.technicianId))).for('update');
  const gone = new Map<string, boolean>();
  for (const j of held) {
    const user = userOf(j.technicianId);
    if (user === null) continue;
    if (!gone.has(user)) gone.set(user, !(await isActiveUser(ctx, user)));
    if (gone.get(user) !== true) continue;
    await tx.update(jobs).set({ technicianId: null, technicianSeenAt: null }).where(eq(jobs.id, j.id));
    await tx.insert(jobEvents).values({ jobId: j.id, fromStatus: j.status, toStatus: j.status, reason: 'Their technician left the company', technicianId: null });
  }
}
