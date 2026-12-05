// The desk's intake and the job queue (ADR-011 §2 to §5, W1 RAD-180). A device is taken in received and numbered: the
// customer found by phone (a party, reused), the model and serial with the warranty worked out from the sale date, the
// photos and signatures uploaded first. A job card answers no price, payment or contact, so a technician reads it too.
import { addDeskCustomer, isDeskCustomer, partiesWithPhone, partyNames } from '@radcore/lib-accounts';
import { type In, type Out, period } from '@radcore/lib-common';
import { AppError, listScope, nextNumber, principalsOf, readyFile, recordLooks, today, type Ctx } from '@radcore/lib-platform';
import { itemLabels, serialKey } from '@radcore/lib-stock';
import { jobEvents, jobPhotos, jobs, jobSignatures, productTypes, serviceModels, serviceTx } from '@radcore/db/service';
import { vUnitSales } from '@radcore/db/views';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import {
  type JOB_STATUSES, OPEN_JOB_STATUSES, type findJobCustomer, type findJobDevice, type getJob, type getJobQueue, type listJobModels, type takeInJob,
  type WARRANTIES,
} from '../contract.ts';
import { JOB_SERIES } from './numbering.ts';
import { alertTechnician, assignNext } from './technicians.ts';

type Warranty = (typeof WARRANTIES)[number];
const e164 = (mobile: string) => `+91${mobile}`;
const notFound = () => new AppError('not_found', 'There is no such job');

/** The last day a sale's warranty covers is the day before its anniversary `months` on (a short month's last day). */
export function warrantyFor(soldOn: string | null, months: number | null, on: string): Warranty {
  if (soldOn === null || months === null) return 'non_warranty';
  const m = Number(soldOn.slice(5, 7)) - 1 + months;
  const first = `${String(Number(soldOn.slice(0, 4)) + Math.floor(m / 12)).padStart(4, '0')}-${String((m % 12) + 1).padStart(2, '0')}-01`;
  const ends = [`${first.slice(0, 8)}${soldOn.slice(8)}`, period(first).end].toSorted()[0] ?? first;
  return on < ends ? 'warranty' : 'out_of_warranty';
}

/** The rows a list answers: the customer by name, the model ours or typed. */
export async function rowsOf(ctx: Ctx, rows: readonly (typeof jobs.$inferSelect)[]) {
  const names = await partyNames(ctx, rows.flatMap((r) => (r.partyId === null ? [] : [r.partyId])));
  const models = await itemLabels(ctx, rows.flatMap((r) => (r.itemId === null ? [] : [r.itemId])));
  return rows.map((r) => ({ id: r.id, number: r.number, status: r.status as (typeof JOB_STATUSES)[number], customer: names.get(r.partyId ?? '') ?? null,
    model: models.get(r.itemId ?? '')?.name ?? r.modelText ?? '', serialNo: r.serialNo, issue: r.issue, warranty: r.warranty as Warranty,
    receivedAt: r.createdAt.toISOString() }));
}

/** POST /jobs/customer: every customer with this mobile, each with their last 10 jobs within the person's jobs:read
 * scope; each one shown is logged as looked at (the architect on RAD-180). */
export async function jobCustomer(ctx: Ctx, { phone }: In<typeof findJobCustomer>): Promise<Out<typeof findJobCustomer>> {
  const found = await partiesWithPhone(ctx, e164(phone));
  await recordLooks(ctx, found.map((p) => ({ table: 'parties', id: p.id })));
  const customers = [];
  for (const p of found) {
    const past = !ctx.can('jobs:read') ? [] : await serviceTx(ctx).select().from(jobs)
      .where(and(eq(jobs.partyId, p.id), listScope(ctx, 'jobs:read', jobs.technicianId))).orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(10);
    customers.push({ ...p, jobs: await rowsOf(ctx, past) });
  }
  return { customers };
}

/** GET /jobs/models: the models we service, by name, and the product types in use. */
export async function jobModels(ctx: Ctx): Promise<Out<typeof listJobModels>> {
  const tx = serviceTx(ctx);
  const rows = await tx.select({ itemId: serviceModels.itemId, productTypeId: serviceModels.productTypeId, warrantyMonths: serviceModels.warrantyMonths })
    .from(serviceModels);
  const types = await tx.select({ id: productTypes.id, name: productTypes.name }).from(productTypes).where(eq(productTypes.active, true))
    .orderBy(asc(productTypes.name));
  const labels = await itemLabels(ctx, rows.map((r) => r.itemId));
  return { items: rows.flatMap((r) => {
    const l = labels.get(r.itemId);
    return l === undefined || !l.active ? [] : [{ ...r, name: l.name, sku: l.sku }];
  }).toSorted((a, b) => a.name.localeCompare(b.name)), types };
}

/** What the desk works out for a device: our unit by its serial (of the chosen model, if one is), its sale date, and
 * the warranty its model gives today. */
async function deviceOf(ctx: Ctx, serialNo: string | null, itemId: string | null) {
  const tx = serviceTx(ctx);
  const [sale] = serialNo === null ? [] : await tx.select().from(vUnitSales)
    .where(and(eq(vUnitSales.serialKey, serialKey(serialNo)), itemId === null ? undefined : eq(vUnitSales.itemId, itemId)))
    .orderBy(desc(vUnitSales.soldOn)).limit(1);
  const modelId = sale?.itemId ?? itemId;
  const [model] = modelId === null ? [] : await tx.select({ months: serviceModels.warrantyMonths }).from(serviceModels)
    .where(eq(serviceModels.itemId, modelId));
  const soldOn = sale?.soldOn ?? null;
  return { unitId: sale?.unitId ?? null, itemId: modelId, soldOn, warrantyMonths: model?.months ?? null,
    warranty: warrantyFor(soldOn, model?.months ?? null, today()) };
}

/** GET /jobs/device: a serial and model as the desk would take them in. */
export async function jobDevice(ctx: Ctx, input: In<typeof findJobDevice>): Promise<Out<typeof findJobDevice>> {
  const d = await deviceOf(ctx, input.serialNo ?? null, input.itemId ?? null);
  const model = d.itemId === null ? null : (await itemLabels(ctx, [d.itemId])).get(d.itemId)?.name ?? null;
  return { ...d, model };
}

/** POST /jobs: the device taken in, received and numbered, its number drawn last (ADR-006 §1). */
export async function takeIn(ctx: Ctx, input: In<typeof takeInJob>): Promise<Out<typeof takeInJob>> {
  const tx = serviceTx(ctx);
  const [model] = input.itemId === null ? [] : await tx.select({ productTypeId: serviceModels.productTypeId }).from(serviceModels)
    .where(eq(serviceModels.itemId, input.itemId));
  if (input.itemId !== null && model === undefined) {
    throw new AppError('not_a_model', 'That item isn’t a model we service', [{ path: ['itemId'], code: 'not_a_model', message: 'Choose a model from the list' }]);
  }
  // The model's type, else the one chosen; fixed from intake (the architect on RAD-180).
  const fromModel = model?.productTypeId ?? null;
  if (fromModel !== null && input.productTypeId !== null && input.productTypeId !== fromModel) {
    throw new AppError('type_from_model', 'This model’s product type is set: it can’t be chosen at the desk',
      [{ path: ['productTypeId'], code: 'type_from_model', message: 'Leave the product type to the model' }]);
  }
  const productTypeId = fromModel ?? input.productTypeId;
  if (productTypeId === null || (fromModel === null && (await tx.select({ id: productTypes.id }).from(productTypes)
    .where(and(eq(productTypes.id, productTypeId), eq(productTypes.active, true)))).length === 0)) {
    throw new AppError('invalid_input', 'Choose the product type', [{ path: ['productTypeId'], code: 'invalid', message: 'Choose the product type' }]);
  }
  const device = await deviceOf(ctx, input.serialNo, input.itemId);
  // A serial that is one of our sales names its model: a typed one beside it would record the wrong device.
  if (input.itemId === null && device.itemId !== null) {
    throw new AppError('invalid_input', 'That serial is one of our sales: choose its model', [{ path: ['itemId'], code: 'invalid', message: 'Choose the model this serial belongs to' }]);
  }
  if (input.warranty !== device.warranty && (!ctx.can('jobs:warranty') || input.warrantyReason === null)) {
    throw new AppError('warranty_override', `The sale date gives ${device.warranty.replaceAll('_', ' ')}: another answer needs jobs:warranty and a reason`,
      [{ path: ['warrantyReason'], code: 'warranty_override', message: 'Say why, or take the worked-out warranty' }]);
  }
  const sent = [...input.photoIds, input.customerSignatureId, input.receiverSignatureId];
  const used = new Set([...(await tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(inArray(jobPhotos.fileId, sent))),
    ...(await tx.select({ id: jobSignatures.fileId }).from(jobSignatures).where(inArray(jobSignatures.fileId, sent)))].map((r) => r.id));
  // On a job already, or sent twice in this one (one id for both signatures, say).
  const reused = [...input.photoIds.map((id, i) => [id, ['photoIds', i]] as const), [input.customerSignatureId, ['customerSignatureId']] as const,
    [input.receiverSignatureId, ['receiverSignatureId']] as const].find(([id], i) => used.has(id) || sent.indexOf(id) < i);
  if (reused !== undefined) throw new AppError('invalid_input', 'That file is already on a job', [{ path: [...reused[1]], code: 'invalid', message: 'Add the file again' }]);
  for (const [i, id] of input.photoIds.entries()) await readyFile(ctx, 'job_photo', id, { wrongKind: ['photoIds', i] });
  await readyFile(ctx, 'job_signature', input.customerSignatureId, { wrongKind: ['customerSignatureId'] });
  await readyFile(ctx, 'job_signature', input.receiverSignatureId, { wrongKind: ['receiverSignatureId'] });
  const partyId = input.customer === null ? await knownParty(ctx, input.partyId ?? '')
    : await addDeskCustomer(ctx, { ...input.customer, phone: e164(input.customer.phone) }, ['customer']);
  const [job] = await tx.insert(jobs).values({ status: 'diagnosis', partyId, itemId: input.itemId, modelText: input.itemId === null ? input.modelText : null,
    productTypeId,
    serialNo: input.serialNo, unitId: device.unitId, colour: input.colour, issue: input.issue, note: input.note, itemsLeft: input.itemsLeft,
    warranty: input.warranty, soldOn: device.soldOn, warrantyReason: input.warranty === device.warranty ? null : input.warrantyReason })
    .returning({ id: jobs.id });
  if (job === undefined) throw new Error('takeIn: no job was written');
  // Given to the next technician for its type (W3), before the number, as the type's turn sorts before the series (§9).
  const technician = await assignNext(ctx, job.id, productTypeId);
  const technicianId = technician === null ? null : `user:${technician}`;
  await tx.insert(jobEvents).values({ jobId: job.id, fromStatus: null, toStatus: 'diagnosis', technicianId });
  if (input.photoIds.length > 0) await tx.insert(jobPhotos).values(input.photoIds.map((fileId, position) => ({ fileId, jobId: job.id, position })));
  await tx.insert(jobSignatures).values([{ jobId: job.id, signer: 'customer', fileId: input.customerSignatureId },
    { jobId: job.id, signer: 'receiver', fileId: input.receiverSignatureId }]);
  // Drawn last (ADR-006 §1), so the counter's row is held for the shortest time.
  const number = await nextNumber(ctx, JOB_SERIES, today());
  await tx.update(jobs).set({ number }).where(eq(jobs.id, job.id));
  if (technician !== null) await alertTechnician(ctx, technician, job.id, number);
  return { id: job.id, number, technician: technicianId === null ? null : (await principalsOf(ctx, [technicianId]))(technicianId).displayName };
}

/** The customer the desk chose from the lookup, as they are. */
async function knownParty(ctx: Ctx, id: string): Promise<string> {
  if (!(await isDeskCustomer(ctx, id))) {
    throw new AppError('invalid_input', 'There’s no such customer', [{ path: ['partyId'], code: 'invalid', message: 'Look the customer up again' }]);
  }
  return id;
}

/** GET /jobs/queue: the open jobs at the person's scope, oldest first, and each stage's count. */
export async function jobQueue(ctx: Ctx): Promise<Out<typeof getJobQueue>> {
  const tx = serviceTx(ctx);
  const open = and(inArray(jobs.status, [...OPEN_JOB_STATUSES]), listScope(ctx, 'jobs:read', jobs.technicianId));
  const counts = await tx.select({ status: jobs.status, n: count() }).from(jobs).where(open).groupBy(jobs.status);
  // shortcut: oldest first stands for most urgent, and 500 open jobs is far past the desk's; W7 (RAD-186) orders by time left.
  const rows = await tx.select().from(jobs).where(open).orderBy(asc(jobs.createdAt), asc(jobs.id)).limit(500);
  return { counts: OPEN_JOB_STATUSES.map((status) => ({ status, n: counts.find((c) => c.status === status)?.n ?? 0 })), jobs: await rowsOf(ctx, rows) };
}

/** A job the person may see, else not_found as if there were none. */
export async function jobFor(ctx: Ctx, id: string) {
  const [job] = await serviceTx(ctx).select().from(jobs).where(eq(jobs.id, id));
  if (job === undefined || !ctx.can('jobs:read', { owner: job.technicianId ?? '' })) throw notFound();
  return job;
}

/** GET /jobs/:id: the job card as taken in, and its history. */
export async function jobById(ctx: Ctx, { id }: In<typeof getJob>): Promise<Out<typeof getJob>> {
  const job = await jobFor(ctx, id);
  const tx = serviceTx(ctx);
  const [row] = await rowsOf(ctx, [job]);
  if (row === undefined) throw notFound();
  const photos = await tx.select({ fileId: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, id)).orderBy(asc(jobPhotos.position));
  const signed = await tx.select().from(jobSignatures).where(eq(jobSignatures.jobId, id));
  const events = await tx.select().from(jobEvents).where(eq(jobEvents.jobId, id)).orderBy(asc(jobEvents.createdAt), asc(jobEvents.id));
  const who = await principalsOf(ctx, events.map((e) => e.createdBy));
  const signature = (signer: string) => signed.find((s) => s.signer === signer)?.fileId ?? null;
  type Status = Out<typeof getJob>['status'];
  return { ...row, colour: job.colour, note: job.note, itemsLeft: job.itemsLeft as Out<typeof getJob>['itemsLeft'], soldOn: job.soldOn,
    warrantyReason: job.warrantyReason, photoIds: photos.map((p) => p.fileId),
    signatureIds: { customer: signature('customer'), receiver: signature('receiver') },
    events: events.map((e) => ({ from: e.fromStatus as Status | null, to: e.toStatus as Status, reason: e.reason, at: e.createdAt.toISOString(),
      by: who(e.createdBy) })) };
}
