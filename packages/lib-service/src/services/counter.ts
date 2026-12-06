// The counter form (ADR-011 §2, §7; W2, RAD-181): the customer's own form from the shop's QR poster, stored as an
// `at_counter` job with no number, clock, technician or party; staff list it, receive it (jobs.ts) or discard it, and
// a sweep deletes one nobody received in time. The door is built at start with the captcha check, as the enquiry form is.
import { counterFormDetails, jobPhotos, jobs, jobSignatures, productTypes, serviceModels, serviceTx } from '@radcore/db/service';
import type { In, Out } from '@radcore/lib-common';
import {
  AppError, confirmPendingFiles, createLink, defineRoute, jobPhotoFileService, jobSignatureFileService, linkMaxDays, linkRecord, type Ctx, type JobContract,
} from '@radcore/lib-platform';
import { randomInt } from 'node:crypto';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import {
  confirmFormFiles, COUNTER_FORM_LINK, discardCounterForm, listCounterFormModels, listCounterForms, startFormPhoto, startFormSignature, submitCounterForm,
} from '../contract-counter.ts';
import { COUNTER_FORM_HOURS } from '../settings.ts';
import { formRemovals, removeFormFiles } from './counter-files.ts';
import { jobModels } from './jobs.ts';

// No 0, O, 1, I or L: read aloud or off a phone screen at the counter.
const REFERENCE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const REFERENCE_LENGTH = 6;

/** Whether the captcha service passes a token (Turnstile, checked outside the transaction). */
export type Captcha = (token: string) => Promise<boolean>;

/** The door's routes, made at start with the captcha check. */
export const createCounterForm = (captcha: Captcha) => ({ routes: [
  defineRoute(listCounterFormModels, publicModels),
  defineRoute(submitCounterForm, takeCounterForm, { before: (input: In<typeof submitCounterForm>) => captcha(input.captcha) }),
  defineRoute(startFormPhoto, (ctx: Ctx, f: In<typeof startFormPhoto>) => addFormFile(ctx, f, 'photo')),
  defineRoute(startFormSignature, (ctx: Ctx, f: In<typeof startFormSignature>) => addFormFile(ctx, f, 'signature')),
  defineRoute(confirmFormFiles, confirmFiles),
] });

/** The form the link names, locked so two uploads can't both take the last place; one received or deleted is not_found. */
async function lockedForm(ctx: Ctx): Promise<string> {
  const id = linkRecord(ctx, COUNTER_FORM_LINK);
  const [form] = await serviceTx(ctx).select({ id: jobs.id }).from(jobs).where(and(eq(jobs.id, id), eq(jobs.status, 'at_counter'))).for('update');
  if (form === undefined) throw new AppError('not_found', 'Not found');
  return id;
}

/** The file's row is written here, at presign, under the form's lock (ADR-011 §7): counted, never left without an owner. */
export async function addFormFile(ctx: Ctx, f: { filename: string; contentType: string }, what: 'photo' | 'signature') {
  const id = await lockedForm(ctx);
  const tx = serviceTx(ctx);
  if (what === 'signature') {
    const have = await tx.select({ f: jobSignatures.fileId }).from(jobSignatures).where(and(eq(jobSignatures.jobId, id), eq(jobSignatures.signer, 'customer')));
    if (have.length > 0) throw new AppError('too_many_files', 'The form holds one signature');
    const up = await jobSignatureFileService.startUpload(ctx, f);
    await tx.insert(jobSignatures).values({ jobId: id, signer: 'customer', fileId: up.id });
    return up;
  }
  return addJobPhoto(ctx, id, f);
}

/** One more photo on a job (at most 3, with the customer's own): the next free place, its row written with the presign. The caller holds the job's lock. */
export async function addJobPhoto(ctx: Ctx, id: string, f: { filename: string; contentType: string }) {
  const tx = serviceTx(ctx);
  const have = await tx.select({ position: jobPhotos.position }).from(jobPhotos).where(eq(jobPhotos.jobId, id));
  const position = [0, 1, 2].find((p) => !have.some((h) => h.position === p));
  if (position === undefined) throw new AppError('too_many_files', 'A job holds at most 3 photos');
  const up = await jobPhotoFileService.startUpload(ctx, f);
  await tx.insert(jobPhotos).values({ fileId: up.id, jobId: id, position });
  return up;
}

export async function confirmFiles(ctx: Ctx): Promise<Record<string, never>> {
  const id = await lockedForm(ctx);
  const tx = serviceTx(ctx);
  const [photos, signatures] = await Promise.all([tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, id)),
    tx.select({ id: jobSignatures.fileId }).from(jobSignatures).where(eq(jobSignatures.jobId, id))]);
  await confirmPendingFiles(ctx, [...photos, ...signatures].map((r) => r.id), true);
  return {};
}

/** GET /public/counter-form/models: names only, no SKU. */
async function publicModels(ctx: Ctx): Promise<Out<typeof listCounterFormModels>> {
  const { items, types } = await jobModels(ctx);
  return { items: items.map((i) => ({ itemId: i.itemId, name: i.name, productTypeId: i.productTypeId })), types };
}

/** POST /public/counter-forms: refused here, inside the transaction, so a failed captcha stores nothing. The answer holds the upload token, so it is never kept for a replay. */
export async function takeCounterForm(ctx: Ctx, f: In<typeof submitCounterForm>,
  { before: passed }: { before: boolean }): Promise<Out<typeof submitCounterForm>> {
  if (!passed) throw new AppError('captcha_failed', 'Please confirm you’re not a robot, then send it again');
  const tx = serviceTx(ctx);
  const [model] = f.itemId === null ? [] : await tx.select({ type: serviceModels.productTypeId }).from(serviceModels).where(eq(serviceModels.itemId, f.itemId));
  if (f.itemId !== null && model === undefined) {
    throw new AppError('not_a_model', 'That isn’t a model we service', [{ path: ['itemId'], code: 'not_a_model', message: 'Choose a model from the list' }]);
  }
  const productTypeId = model?.type ?? f.productTypeId;
  if (productTypeId !== null && (await tx.select({ id: productTypes.id }).from(productTypes)
    .where(and(eq(productTypes.id, productTypeId), eq(productTypes.active, true)))).length === 0) {
    throw new AppError('invalid_input', 'Choose the product type', [{ path: ['productTypeId'], code: 'invalid', message: 'Choose the product type' }]);
  }
  // The warranty is worked out at "Receive device", from the sale date; until then a placeholder.
  const [job] = await tx.insert(jobs).values({ status: 'at_counter', itemId: f.itemId, modelText: f.itemId === null ? f.modelText : null,
    productTypeId, serialNo: f.serialNo, colour: f.colour, issue: f.issue, warranty: 'non_warranty' }).returning({ id: jobs.id });
  if (job === undefined) throw new Error('the form was not stored');
  // The reference the customer shows at the counter: unique among open forms, so a clash (rare) draws again.
  for (let tries = 0; tries < 10; tries++) {
    const reference = Array.from({ length: REFERENCE_LENGTH }, () => REFERENCE_CHARS[randomInt(REFERENCE_CHARS.length)]).join('');
    const stored = await tx.insert(counterFormDetails).values({ jobId: job.id, reference, name: f.name, phone: f.phone, email: f.email, city: f.city,
      pincode: f.pincode }).onConflictDoNothing({ target: counterFormDetails.reference }).returning({ reference: counterFormDetails.reference });
    if (stored.length > 0) {
      // The token for the form's uploads: good until the form is received or deleted, and never past the sweep's hours or the links' longest life.
      const hours = Math.min(ctx.settings.get(COUNTER_FORM_HOURS), ctx.settings.get(linkMaxDays) * 24);
      const { token } = await createLink(ctx, { action: COUNTER_FORM_LINK, recordTable: 'jobs', recordId: job.id, expiresAt: new Date(Date.now() + hours * 3_600_000) });
      return { reference, token };
    }
  }
  throw new Error('no free form reference');
}

/** GET /jobs/counter. */
export async function counterForms(ctx: Ctx): Promise<Out<typeof listCounterForms>> {
  // A form has no owner, so there is no scope to apply: whoever holds jobs:intake sees every form, as receive and discard act on any.
  if (!ctx.can('jobs:intake')) return { forms: [] };
  const rows = await serviceTx(ctx).select({ j: jobs, d: counterFormDetails }).from(jobs).innerJoin(counterFormDetails, eq(counterFormDetails.jobId, jobs.id))
    .where(eq(jobs.status, 'at_counter')).orderBy(asc(jobs.createdAt), asc(jobs.id)).limit(500);
  const ids = rows.map(({ j }) => j.id);
  const tx = serviceTx(ctx);
  const [photos, signed] = ids.length === 0 ? [[], []] : await Promise.all([
    tx.select({ jobId: jobPhotos.jobId }).from(jobPhotos).where(inArray(jobPhotos.jobId, ids)),
    tx.select({ jobId: jobSignatures.jobId }).from(jobSignatures).where(inArray(jobSignatures.jobId, ids))]);
  return { forms: rows.map(({ j: r, d }) => ({ id: r.id, reference: d.reference, at: r.createdAt.toISOString(), name: d.name, phone: d.phone, email: d.email,
    city: d.city, pincode: d.pincode, itemId: r.itemId, modelText: r.modelText, productTypeId: r.productTypeId, serialNo: r.serialNo,
    colour: r.colour, issue: r.issue, signed: signed.some((s) => s.jobId === r.id), photos: photos.filter((p) => p.jobId === r.id).length })) };
}

/** Deletes a form (its rows cascade), its files' rows, and, by a job after the commit, its files from incoming/ (ADR-011 §7); false if there was none.
 * The file keys are read before the delete takes the form's row, so an upload presigned in between is not removed here: its object is left to
 * incoming/'s one-day rule, the accepted backstop (auditor-2 on #629). */
async function deleteForm(ctx: Ctx, id: string): Promise<boolean> {
  const removals = await formRemovals(ctx, id);
  const gone = await serviceTx(ctx).delete(jobs).where(and(eq(jobs.id, id), eq(jobs.status, 'at_counter'))).returning({ id: jobs.id });
  if (gone.length > 0) await removeFormFiles(ctx, removals);
  return gone.length > 0;
}

/** POST /jobs/:id/discard: the form is deleted (it holds personal data, and no number was drawn for it), with its files. */
export async function discardForm(ctx: Ctx, { id }: In<typeof discardCounterForm>): Promise<Out<typeof discardCounterForm>> {
  if (!await deleteForm(ctx, id)) throw new AppError('not_found', 'There is no such form');
  return {};
}

/** Every hour: a form not received within `service.counter_form_hours` is deleted, as a discarded one is. */
export const counterFormsSweep: JobContract<object | null> = {
  name: 'service.counter-forms-sweep',
  principal: { kind: 'system', name: 'counter-forms-sweep', permissions: [] },
  input: z.strictObject({}).nullable(),
  every: '17 * * * *',
  oneAtATime: true,
};

export async function sweepCounterForms(ctx: Ctx): Promise<void> {
  const cutoff = new Date(Date.now() - ctx.settings.get(COUNTER_FORM_HOURS) * 3_600_000);
  const old = await serviceTx(ctx).select({ id: counterFormDetails.jobId }).from(counterFormDetails).where(lt(counterFormDetails.createdAt, cutoff)).limit(200);
  for (const r of old) await deleteForm(ctx, r.id);
}
