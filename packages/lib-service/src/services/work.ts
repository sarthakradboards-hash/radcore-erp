// Diagnosis (ADR-011 §2, §5, §6; W4 RAD-183): while a job is in `diagnosis` its technician ticks the type's checklist,
// picks parts from the catalog and submits the diagnosis (→ `quote`), or finds it can't be fixed (→ `ready`, not
// repaired). Every write locks the job first (§9). Nothing here answers a price.
import { checklistItems, jobChecks, jobDiagnoses, jobEvents, jobParts, jobs, productTypes, serviceModels, servicePartFits, serviceParts, serviceTx } from '@radcore/db/service';
import type { In, Out } from '@radcore/lib-common';
import { AppError, principalsOf, type Ctx } from '@radcore/lib-platform';
import { itemLabels, itemPictureUrls, quantitiesAt } from '@radcore/lib-stock';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { getJobWork, listJobParts, markCantFix, putJobChecks, putJobParts, putJobType, submitDiagnosis } from '../contract.ts';
import { PARTS_PLACE } from '../settings.ts';
import { jobFor } from './jobs.ts';

const invalid = (path: (string | number)[], message: string) => new AppError('invalid_input', message, [{ path, code: 'invalid', message }]);

/** The job if the person may work on it (else not_found, as if there were none), locked for a write in one of `statuses`. */
export async function workOn(ctx: Ctx, id: string, statuses: readonly string[] | null = ['diagnosis']) {
  const tx = serviceTx(ctx);
  const [job] = statuses === null ? await tx.select().from(jobs).where(eq(jobs.id, id)) : await tx.select().from(jobs).where(eq(jobs.id, id)).for('update');
  if (job === undefined || !ctx.can('jobs:work', { owner: job.technicianId ?? '' })) throw new AppError('not_found', 'There is no such job');
  if (statuses !== null && !statuses.includes(job.status)) {
    throw new AppError('wrong_status', `This job is ${job.status.replaceAll('_', ' ')}: it can be changed only while in ${statuses.join(' or ')}`);
  }
  return job;
}

/** The job's type's active parts, each with whether it fits the job's model (a part naming no model fits all). */
async function partsFor(ctx: Ctx, job: typeof jobs.$inferSelect) {
  const tx = serviceTx(ctx);
  const parts = job.productTypeId === null ? [] : await tx.select({ itemId: serviceParts.itemId }).from(serviceParts)
    .where(and(eq(serviceParts.productTypeId, job.productTypeId), eq(serviceParts.active, true)));
  const ids = parts.map((p) => p.itemId);
  const fits = ids.length === 0 ? [] : await tx.select().from(servicePartFits).where(inArray(servicePartFits.partId, ids));
  return ids.map((itemId) => {
    const models = fits.filter((f) => f.partId === itemId);
    return { itemId, fits: models.length === 0 || models.some((f) => f.modelId === job.itemId) };
  });
}

/** GET /jobs/:id/work. */
export async function jobWork(ctx: Ctx, { id }: In<typeof getJobWork>): Promise<Omit<Out<typeof getJobWork>, 'bill'>> {
  const job = await jobFor(ctx, id);
  const tx = serviceTx(ctx);
  const types = await tx.select({ id: productTypes.id, name: productTypes.name }).from(productTypes).where(eq(productTypes.active, true))
    .orderBy(asc(productTypes.nameKey));
  const type = job.productTypeId ?? '';
  const lines = await tx.select().from(checklistItems).where(eq(checklistItems.productTypeId, type)).orderBy(asc(checklistItems.position));
  const ticks = await tx.select().from(jobChecks).where(and(eq(jobChecks.jobId, id), eq(jobChecks.productTypeId, type)));
  const [model] = job.itemId === null ? [] : await tx.select({ id: serviceModels.itemId }).from(serviceModels).where(eq(serviceModels.itemId, job.itemId));
  const picked = await tx.select().from(jobParts).where(eq(jobParts.jobId, id));
  const labels = await itemLabels(ctx, picked.map((p) => p.itemId));
  const [diagnosis] = await tx.select().from(jobDiagnoses).where(eq(jobDiagnoses.jobId, id));
  const who = await principalsOf(ctx, diagnosis === undefined ? [] : [diagnosis.createdBy]);
  return {
    productTypeId: job.productTypeId, typeFixed: model !== undefined, types,
    // The type's checks with their ticks, then ticked checks since taken off the list (read-only).
    checklist: [...lines.map((l) => ({ text: l.text, ok: ticks.find((t) => t.text === l.text)?.ok ?? null, listed: true })),
      ...ticks.filter((t) => !lines.some((l) => l.text === t.text)).map((t) => ({ text: t.text, ok: t.ok, listed: false }))],
    parts: picked.map((p) => ({ itemId: p.itemId, sku: labels.get(p.itemId)?.sku ?? '', name: labels.get(p.itemId)?.name ?? '', count: p.quantity }))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
    diagnosis: diagnosis === undefined ? null : { note: diagnosis.note, at: diagnosis.createdAt.toISOString(), by: who(diagnosis.createdBy) },
    outcome: job.outcome as Out<typeof getJobWork>['outcome'],
  };
}

/** PUT /jobs/:id/checks: the lines given are set, the rest left as they were. */
export async function setJobChecks(ctx: Ctx, { id, checks }: In<typeof putJobChecks>): Promise<Out<typeof putJobChecks>> {
  const job = await workOn(ctx, id);
  const tx = serviceTx(ctx);
  const productTypeId = job.productTypeId ?? '';
  const lines = new Set((await tx.select({ text: checklistItems.text }).from(checklistItems).where(eq(checklistItems.productTypeId, productTypeId))).map((l) => l.text));
  const stray = checks.findIndex((c) => !lines.has(c.text));
  if (stray >= 0) throw invalid(['checks', stray, 'text'], 'That line isn’t on this checklist');
  if (checks.length > 0) {
    await tx.delete(jobChecks).where(and(eq(jobChecks.jobId, id), eq(jobChecks.productTypeId, productTypeId), inArray(jobChecks.text, checks.map((c) => c.text))));
    await tx.insert(jobChecks).values(checks.map((c) => ({ jobId: id, productTypeId, text: c.text, ok: c.ok })));
  }
  return {};
}

/** PUT /jobs/:id/type (jobs:assign): a type chosen at intake because the model has none may change; the parts picked for the old one are dropped. */
export async function setJobType(ctx: Ctx, { id, productTypeId, reason }: In<typeof putJobType>): Promise<Out<typeof putJobType>> {
  const tx = serviceTx(ctx);
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for('update');
  if (job === undefined || !ctx.can('jobs:assign')) throw new AppError('not_found', 'There is no such job');
  if (job.status !== 'diagnosis') throw new AppError('wrong_status', `This job is ${job.status.replaceAll('_', ' ')}: its type can be changed only in diagnosis`);
  const [model] = job.itemId === null ? [] : await tx.select({ id: serviceModels.itemId }).from(serviceModels).where(eq(serviceModels.itemId, job.itemId));
  if (model !== undefined) throw new AppError('type_fixed', 'The model names this job’s type: change it in setup');
  const [type] = await tx.select({ id: productTypes.id }).from(productTypes).where(and(eq(productTypes.id, productTypeId), eq(productTypes.active, true)));
  if (type === undefined) throw new AppError('unknown_product_type', 'There is no such product type');
  if (productTypeId === job.productTypeId) return {};
  await tx.update(jobs).set({ productTypeId }).where(eq(jobs.id, id));
  await tx.delete(jobParts).where(eq(jobParts.jobId, id));
  await tx.insert(jobEvents).values({ jobId: id, fromStatus: 'diagnosis', toStatus: 'diagnosis', reason });
  return {};
}

/** GET /jobs/:id/parts: by name, with each part's first picture and its stock at the parts store. */
export async function jobPartsPicker(ctx: Ctx, { id }: In<typeof listJobParts>): Promise<Out<typeof listJobParts>> {
  const parts = await partsFor(ctx, await workOn(ctx, id, null));
  const ids = parts.map((p) => p.itemId);
  const labels = await itemLabels(ctx, ids);
  const pictures = await itemPictureUrls(ctx, ids);
  const store = ctx.settings.get(PARTS_PLACE);
  const there = store === '' ? null : await quantitiesAt(ctx, ids.map((itemId) => ({ itemId, locationId: store })));
  return { parts: parts.flatMap((p) => {
    const l = labels.get(p.itemId);
    return l === undefined || !l.active ? [] : [{ ...p, sku: l.sku, name: l.name, pictureUrl: pictures.get(p.itemId) ?? null,
      stock: there?.get(`${p.itemId} ${store}`) ?? null }];
  }).toSorted((a, b) => a.name.localeCompare(b.name)) };
}

/** PUT /jobs/:id/parts (in diagnosis, or quote when more work is found): any active part of the job's type, fitting or not ("show all"). */
export async function setJobParts(ctx: Ctx, { id, parts }: In<typeof putJobParts>): Promise<Out<typeof putJobParts>> {
  const job = await workOn(ctx, id, ['diagnosis', 'quote']);
  const allowed = new Set((await partsFor(ctx, job)).map((p) => p.itemId));
  const stray = parts.findIndex((p) => !allowed.has(p.itemId));
  if (stray >= 0) {
    throw new AppError('not_a_part', 'Pick parts of this job’s product type from the list',
      [{ path: ['parts', stray, 'itemId'], code: 'not_a_part', message: 'Pick a part from the list' }]);
  }
  const tx = serviceTx(ctx);
  // A fitted part is never deleted (RC-064): only the picks not yet fitted are rewritten, and a pick of a fitted part is left as fitted.
  await tx.delete(jobParts).where(and(eq(jobParts.jobId, id), isNull(jobParts.transferId)));
  if (parts.length > 0) await tx.insert(jobParts).values(parts.map((p) => ({ jobId: id, itemId: p.itemId, quantity: p.count }))).onConflictDoNothing();
  return {};
}

/** Moves a locked job on from `from`, with its history row. */
export async function moveJob(ctx: Ctx, id: string, from: string, set: { status: string; outcome?: 'repaired' | 'not_repaired' | null }, reason: string | null) {
  const tx = serviceTx(ctx);
  await tx.update(jobs).set(set).where(and(eq(jobs.id, id), eq(jobs.status, from)));
  await tx.insert(jobEvents).values({ jobId: id, fromStatus: from, toStatus: set.status, reason });
}

/** POST /jobs/:id/diagnosis. */
export async function diagnose(ctx: Ctx, { id, note }: In<typeof submitDiagnosis>): Promise<Out<typeof submitDiagnosis>> {
  await workOn(ctx, id);
  await serviceTx(ctx).insert(jobDiagnoses).values({ jobId: id, note });
  await moveJob(ctx, id, 'diagnosis', { status: 'quote' }, null);
  return {};
}

/** POST /jobs/:id/cant-fix. */
export async function cantFix(ctx: Ctx, { id, reason }: In<typeof markCantFix>): Promise<Out<typeof markCantFix>> {
  await workOn(ctx, id);
  await moveJob(ctx, id, 'diagnosis', { status: 'ready', outcome: 'not_repaired' }, reason);
  return {};
}
