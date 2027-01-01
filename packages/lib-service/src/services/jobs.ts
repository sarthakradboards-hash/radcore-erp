// The desk's intake and the job queue (ADR-011 §2 to §5, W1 RAD-180). A device is taken in received and numbered: the
// customer found by phone (a party, reused), the model and serial with the warranty worked out from the sale date, the
// photos and signatures uploaded first. A job card answers no price, payment or contact, so a technician reads it too.
import { addDeskCustomer, isDeskCustomer, partiesWithPhone, partyNames } from '@radcore/lib-accounts';
import { addDays, type In, type Out, period } from '@radcore/lib-common';
import { AppError, listScope, nextNumber, principalsOf, readyFile, recordLooks, today, type Ctx } from '@radcore/lib-platform';
import { itemLabels, serialKey } from '@radcore/lib-stock';
import { releaseFormFiles } from './counter-files.ts';
import { clockOf, daysOpen, movesOf, turnaround, type Days } from './deadline.ts';
import { counterFormDetails, jobEvents, jobPhotos, jobs, jobSignatures, productTypes, serviceModels, serviceTx } from '@radcore/db/service';
import { vUnitSales } from '@radcore/db/views';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import {
  type JOB_STATUSES, OPEN_JOB_STATUSES, type findJobCustomer, type findJobDevice, type getJob, type getJobQueue, type listJobModels, type receiveCounterForm, type takeInJob,
  type WARRANTIES,
} from '../contract.ts';
import { DIAGNOSIS_DAYS, REPAIR_DAYS } from '../settings.ts';
import { JOB_SERIES } from './numbering.ts';
import { alertTechnician, assignNext } from './technicians.ts';

type Warranty = (typeof WARRANTIES)[number];
const e164 = (mobile: string) => `+91${mobile}`;
const notFound = () => new AppError('not_found', 'There is no such job');

/** The first day a sale's warranty no longer covers: its anniversary `months` on (a short month's last day). */
function endsOn(soldOn: string, months: number): string {
  const m = Number(soldOn.slice(5, 7)) - 1 + months;
  const first = `${String(Number(soldOn.slice(0, 4)) + Math.floor(m / 12)).padStart(4, '0')}-${String((m % 12) + 1).padStart(2, '0')}-01`;
  return [`${first.slice(0, 8)}${soldOn.slice(8)}`, period(first).end].toSorted()[0] ?? first;
}

/** The last day covered (RAD-273's unit page). */
export const coveredUntil = (soldOn: string, months: number): string => addDays(endsOn(soldOn, months), -1);

export function warrantyFor(soldOn: string | null, months: number | null, on: string): Warranty {
  if (soldOn === null || months === null) return 'non_warranty';
  return on < endsOn(soldOn, months) ? 'warranty' : 'out_of_warranty';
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
    .orderBy(desc(vUnitSales.invoicedOn)).limit(1);
  const modelId = sale?.itemId ?? itemId;
  const [model] = modelId === null ? [] : await tx.select({ months: serviceModels.warrantyMonths }).from(serviceModels)
    .where(eq(serviceModels.itemId, modelId));
  const soldOn = sale?.soldOn ?? null;
  return { unitId: sale?.unitId ?? null, itemId: modelId, soldOn, warrantyMonths: model?.months ?? null,
    warranty: warrantyFor(soldOn, model?.months ?? null, today()),
    // A franchise's sale with nobody's date yet: the desk asks for it rather than answering (D-054).
    riderNeeded: sale?.franchise === true && soldOn === null };
}

/** GET /jobs/device: a serial and model as the desk would take them in. */
export async function jobDevice(ctx: Ctx, input: In<typeof findJobDevice>): Promise<Out<typeof findJobDevice>> {
  const d = await deviceOf(ctx, input.serialNo ?? null, input.itemId ?? null);
  const model = d.itemId === null ? null : (await itemLabels(ctx, [d.itemId])).get(d.itemId)?.name ?? null;
  return { ...d, model };
}

/** POST /jobs: the device taken in, received and numbered, its number drawn last (ADR-006 §1). */
export const takeIn = (ctx: Ctx, input: In<typeof takeInJob>): Promise<Out<typeof takeInJob>> => receive(ctx, input, null);

/** POST /jobs/:id/receive: "Receive device": a counter form (W2) becomes a received job, as a desk intake makes one. The
 * form is locked first (ADR-011 §9); one already received or discarded is not_found. */
export const receiveForm = (ctx: Ctx, { id, ...input }: In<typeof receiveCounterForm>): Promise<Out<typeof receiveCounterForm>> => receive(ctx, input, id);

async function receive(ctx: Ctx, input: Omit<In<typeof takeInJob>, 'customerSignatureId'> & { customerSignatureId: string | null }, formId: string | null): Promise<Out<typeof takeInJob>> {
  const tx = serviceTx(ctx);
  if (formId !== null) {
    const [form] = await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.id, formId), eq(jobs.status, 'at_counter'))).for('update');
    if (form === undefined) throw notFound();
  }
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
  const decided = ctx.can('jobs:warranty') && input.warrantyReason !== null;
  if (device.riderNeeded && !decided) {
    throw new AppError('rider_needed', 'A franchise sold this one: record when its rider bought it, or decide the warranty with a reason',
      [{ path: ['warrantyReason'], code: 'rider_needed', message: 'Record the rider, or say why' }]);
  }
  if (input.warranty !== device.warranty && !decided) {
    throw new AppError('warranty_override', `The sale date gives ${device.warranty.replaceAll('_', ' ')}: another answer needs the permission to set a warranty, and a reason`,
      [{ path: ['warrantyReason'], code: 'warranty_override', message: 'Say why, or take the worked-out warranty' }]);
  }
  // What the customer already sent with the form: their photos take places, and their signature is the one drawn.
  const sent = formId === null ? [] : await tx.select({ position: jobPhotos.position, fileId: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, formId));
  const [drawn] = formId === null ? [] : await tx.select({ fileId: jobSignatures.fileId }).from(jobSignatures)
    .where(and(eq(jobSignatures.jobId, formId), eq(jobSignatures.signer, 'customer')));
  const free = [0, 1, 2].filter((p) => !sent.some((s) => s.position === p));
  if (input.photoIds.length > free.length) throw new AppError('too_many_files', 'A job holds at most 3 photos, with the customer’s own');
  if (drawn === undefined && input.customerSignatureId === null) {
    throw new AppError('invalid_input', 'Take the customer’s signature', [{ path: ['customerSignatureId'], code: 'required', message: 'Take the customer’s signature' }]);
  }
  if (drawn !== undefined && input.customerSignatureId !== null) {
    throw new AppError('invalid_input', 'The customer already signed on the form', [{ path: ['customerSignatureId'], code: 'invalid', message: 'Leave it out: their own signature is used' }]);
  }
  const slots = [...input.photoIds, input.customerSignatureId, input.receiverSignatureId];
  const picked = slots.filter((id) => id !== null);
  const used = new Set([...(await tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(inArray(jobPhotos.fileId, picked))),
    ...(await tx.select({ id: jobSignatures.fileId }).from(jobSignatures).where(inArray(jobSignatures.fileId, picked)))].map((r) => r.id));
  // On a job already, or sent twice in this one (one id for both signatures, say).
  const reused = [...input.photoIds.map((id, i) => [id, ['photoIds', i]] as const), [input.customerSignatureId, ['customerSignatureId']] as const,
    [input.receiverSignatureId, ['receiverSignatureId']] as const].find(([id], i) => id !== null && (used.has(id) || slots.indexOf(id) < i));
  if (reused !== undefined) throw new AppError('invalid_input', 'That file is already on a job', [{ path: [...reused[1]], code: 'invalid', message: 'Add the file again' }]);
  for (const [i, id] of input.photoIds.entries()) await readyFile(ctx, 'job_photo', id, { wrongKind: ['photoIds', i] });
  // The customer's own files must have passed their check before they become the record: their key changes below, so a
  // check still running would never land (not_ready), and a refused one isn't kept (upload_refused).
  for (const s of sent) await readyFile(ctx, 'job_photo', s.fileId);
  if (drawn !== undefined) await readyFile(ctx, 'job_signature', drawn.fileId);
  if (drawn === undefined && input.customerSignatureId !== null) await readyFile(ctx, 'job_signature', input.customerSignatureId, { wrongKind: ['customerSignatureId'] });
  await readyFile(ctx, 'job_signature', input.receiverSignatureId, { wrongKind: ['receiverSignatureId'] });
  const partyId = input.customer === null ? await knownParty(ctx, input.partyId ?? '')
    : await addDeskCustomer(ctx, { ...input.customer, phone: e164(input.customer.phone) }, ['customer']);
  const values = { status: 'diagnosis', partyId, itemId: input.itemId, modelText: input.itemId === null ? input.modelText : null,
    productTypeId,
    serialNo: input.serialNo, unitId: device.unitId, colour: input.colour, issue: input.issue, note: input.note, itemsLeft: input.itemsLeft,
    warranty: input.warranty, soldOn: device.soldOn, warrantyReason: input.warranty === device.warranty && !device.riderNeeded ? null : input.warrantyReason };
  // The form's own customer details go: they are the party's now (W2).
  const [job] = formId === null ? await tx.insert(jobs).values(values).returning({ id: jobs.id })
    : await tx.update(jobs).set(values).where(eq(jobs.id, formId)).returning({ id: jobs.id });
  if (formId !== null) {
    await tx.delete(counterFormDetails).where(eq(counterFormDetails.jobId, formId));
    // The customer's uploads become the record: their staged copies move to their keys (ADR-011 §7).
    await releaseFormFiles(ctx, formId);
  }
  if (job === undefined) throw new Error('takeIn: no job was written');
  // Given to the next technician for its type (W3), before the number, as the type's turn sorts before the series (§9).
  const technician = await assignNext(ctx, job.id, productTypeId);
  const technicianId = technician === null ? null : `user:${technician}`;
  await tx.insert(jobEvents).values({ jobId: job.id, fromStatus: formId === null ? null : 'at_counter', toStatus: 'diagnosis', technicianId });
  if (input.photoIds.length > 0) await tx.insert(jobPhotos).values(input.photoIds.map((fileId, i) => ({ fileId, jobId: job.id, position: free[i] ?? i })));
  await tx.insert(jobSignatures).values([...drawn === undefined && input.customerSignatureId !== null
    ? [{ jobId: job.id, signer: 'customer', fileId: input.customerSignatureId }] : [], { jobId: job.id, signer: 'receiver', fileId: input.receiverSignatureId }]);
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

/** Each job's deadline clock, days open and turnaround (ADR-011 §8), worked out from its moves now; the history is read for all the jobs at once. */
export async function clocksOf(ctx: Ctx, rows: readonly { id: string }[]) {
  const days: Days = { diagnosis: ctx.settings.get(DIAGNOSIS_DAYS), repair: ctx.settings.get(REPAIR_DAYS) };
  const events = rows.length === 0 ? [] : await serviceTx(ctx).select().from(jobEvents).where(inArray(jobEvents.jobId, rows.map((r) => r.id)))
    .orderBy(asc(jobEvents.createdAt), asc(jobEvents.id));
  const now = new Date();
  return rows.map((row) => {
    const moves = movesOf(events.filter((e) => e.jobId === row.id));
    const clock = clockOf(moves, days, now);
    return { clock: clock === null ? null : { kind: clock.kind, dueAt: clock.dueAt.toISOString(), leftMs: Math.round(clock.leftMs), allowedMs: clock.allowedMs, state: clock.state },
      daysOpen: daysOpen(moves, now), tat: turnaround(moves, days) };
  });
}

/** GET /jobs/queue: the open jobs at the person's scope, the overdue and the nearest to their deadline first (with `show: 'overdue'`, only
 * the overdue), each stage's count, and how many are overdue in all. */
export async function jobQueue(ctx: Ctx, { show }: In<typeof getJobQueue>): Promise<Out<typeof getJobQueue>> {
  const tx = serviceTx(ctx);
  const open = and(inArray(jobs.status, [...OPEN_JOB_STATUSES]), listScope(ctx, 'jobs:read', jobs.technicianId));
  const counts = await tx.select({ status: jobs.status, n: count() }).from(jobs).where(open).groupBy(jobs.status);
  // Every open job's clock is worked out, so the overdue count is the list's; the list shows the first 500: the least time left first, jobs with no clock after, oldest first.
  const all = await tx.select().from(jobs).where(open).orderBy(asc(jobs.createdAt), asc(jobs.id));
  const clocks = await clocksOf(ctx, all);
  const paired = all.map((job, i) => ({ job, c: clocks[i] }));
  const late = paired.filter((p) => p.c?.clock?.state === 'overdue');
  const shown = (show === 'overdue' ? late : paired).toSorted((a, b) => (a.c?.clock?.leftMs ?? Number.MAX_SAFE_INTEGER) - (b.c?.clock?.leftMs ?? Number.MAX_SAFE_INTEGER)).slice(0, 500);
  const rows = await rowsOf(ctx, shown.map((p) => p.job));
  return { counts: OPEN_JOB_STATUSES.map((status) => ({ status, n: counts.find((c) => c.status === status)?.n ?? 0 })), overdue: late.length,
    jobs: rows.map((row, i) => ({ ...row, clock: shown[i]?.c?.clock ?? null, daysOpen: shown[i]?.c?.daysOpen ?? null })) };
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
  const [timed, [row]] = [(await clocksOf(ctx, [job]))[0], await rowsOf(ctx, [job])];
  if (timed === undefined || row === undefined) throw notFound();
  const photos = await tx.select({ fileId: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, id)).orderBy(asc(jobPhotos.position));
  const signed = await tx.select().from(jobSignatures).where(eq(jobSignatures.jobId, id));
  const events = await tx.select().from(jobEvents).where(eq(jobEvents.jobId, id)).orderBy(asc(jobEvents.createdAt), asc(jobEvents.id));
  const who = await principalsOf(ctx, events.map((e) => e.createdBy));
  const signature = (signer: string) => signed.find((s) => s.signer === signer)?.fileId ?? null;
  type Status = Out<typeof getJob>['status'];
  return { ...row, clock: timed.clock, daysOpen: timed.daysOpen, tat: timed.tat, colour: job.colour, note: job.note, itemsLeft: job.itemsLeft as Out<typeof getJob>['itemsLeft'], soldOn: job.soldOn,
    warrantyReason: job.warrantyReason, photoIds: photos.map((p) => p.fileId),
    signatureIds: { customer: signature('customer'), receiver: signature('receiver') },
    events: events.map((e) => ({ from: e.fromStatus as Status | null, to: e.toStatus as Status, reason: e.reason, at: e.createdAt.toISOString(),
      by: who(e.createdBy) })) };
}
