// A job's tracking link (ADR-011 §7; W5 RAD-184): made under jobs:share, shows the status and the estimate sent, and takes the
// customer's decline. The link's own job is the only one it reads or writes (`linkRecord`), and it shows no staff name or cost.
import { estimateLines, estimates, jobPhotos, jobs, serviceTx } from '@radcore/db/service';
import { lineAmount, percentString, quantityString, roundMoney, sum, unitPriceString, type In, type Out } from '@radcore/lib-common';
import { AppError, confirmPendingFiles, createLink, dropFiles, jobSignatureFileService, pendingFiles, today, type Ctx, linkMaxDays, linkRecord, linkUrl } from '@radcore/lib-platform';
import { jobBillTotal, jobReceipts } from '@radcore/lib-sales';
import { itemLabels } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { approveJobLink, confirmJobPhotos, declineJobLink, shareJob, startJobPhoto, startJobSignature, viewJobLink, viewJobReceipts } from '../contract.ts';
import { TRACK_LINK_DAYS } from '../settings.ts';
import { addJobPhoto } from './counter.ts';
import { dropSignature, lockJob, recordAnswer, sentVersion } from './estimates.ts';
import { jobFor } from './jobs.ts';

const ACTION = 'service.track';
const DAY = 86_400_000;

/** POST /jobs/:id/links (jobs:share): a fresh link to the job; its token is only in this answer. */
export async function shareJobLink(ctx: Ctx, { id }: In<typeof shareJob>): Promise<Out<typeof shareJob>> {
  if (!ctx.can('jobs:share')) throw new AppError('not_found', 'There is no such job');
  await jobFor(ctx, id);
  const days = Math.min(ctx.settings.get(TRACK_LINK_DAYS), ctx.settings.get(linkMaxDays));
  const expiresAt = new Date(Date.now() + days * DAY);
  const link = await createLink(ctx, { action: ACTION, recordTable: 'jobs', recordId: id, expiresAt });
  return { id: link.id, token: link.token, path: linkUrl('', '/l/job', link.token), expiresAt: expiresAt.toISOString() };
}

/** POST /l/job (a `service.track` link): the link's own job, its documents so far, and what is left to pay. */
export async function jobByLink(ctx: Ctx): Promise<Out<typeof viewJobLink>> {
  const id = linkRecord(ctx, ACTION);
  const tx = serviceTx(ctx);
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, id));
  if (job === undefined) throw new AppError('not_found', 'Not found');
  const [model] = job.itemId === null ? [] : [...(await itemLabels(ctx, [job.itemId])).values()];
  // The customer sees an estimate only once it is sent: never a draft or a version revised away.
  const [latest] = await tx.select().from(estimates).where(and(eq(estimates.jobId, id), inArray(estimates.status, ['sent', 'approved', 'declined']))).orderBy(desc(estimates.version)).limit(1);
  const lines = latest === undefined ? [] : await tx.select().from(estimateLines).where(eq(estimateLines.estimateId, latest.id)).orderBy(asc(estimateLines.lineNo));
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  const shown = lines.map((l) => ({ lineNo: l.lineNo, name: labels.get(l.itemId)?.name ?? '', count: l.quantity, rate: l.rate, amount: lineAmount(String(l.quantity), l.rate) }));
  const quotation = latest === undefined ? null : { version: latest.version, status: latest.status as 'sent' | 'approved' | 'declined', lines: shown, total: roundMoney(sum(shown.map((l) => l.amount))) };
  const photos = await tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, id));
  return { number: job.number, status: job.status, outcome: job.outcome as Out<typeof viewJobLink>['outcome'], model: model?.name ?? job.modelText ?? '', receivedAt: job.createdAt.toISOString(),
    // The estimate to answer: the sent version, while the job waits in approval.
    estimate: job.status === 'approval' && quotation?.status === 'sent' ? quotation : null,
    receipt: job.number === null ? null : { serialNo: job.serialNo, colour: job.colour, issue: job.issue, itemsLeft: job.itemsLeft },
    quotation,
    // What the bill will ask, GST and all: the approved lines, a warranty line at 0, as billJob bills them.
    amountDue: job.status === 'ready' && job.outcome === 'repaired' && quotation?.status === 'approved'
      ? await jobBillTotal(ctx, today(), lines.map((l) => ({ itemId: l.itemId, qty: quantityString().parse(String(l.quantity)),
        rate: unitPriceString().parse(l.warranty ? '0' : l.rate), discountPercent: percentString().parse('0') }))).catch(noRate) : null,
    canAddPhotos: job.status === 'diagnosis', photos: photos.length - (await pendingFiles(ctx, photos.map((p) => p.id))).length };
}

/** An HSN with no rate today shows no amount: the page must still open, and the bill itself says what's missing. */
function noRate(e: unknown): null {
  if (e instanceof AppError && e.code === 'no_gst_rate') return null;
  throw e;
}

/** POST /l/job/photo: the customer adds a photo while the job is received and awaiting diagnosis. */
export async function startPhotoByLink(ctx: Ctx, f: In<typeof startJobPhoto>) {
  const id = linkRecord(ctx, ACTION);
  await lockJob(ctx, id, 'diagnosis', false);
  // A photo never confirmed (its upload failed) holds no place: its row goes before the next is counted.
  // shortcut: a second tab's upload still in flight loses its row too, give each presign a client key if that is ever seen.
  const tx = serviceTx(ctx);
  const held = (await tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, id))).map((r) => r.id);
  const failed = await pendingFiles(ctx, held);
  if (failed.length > 0) {
    await tx.delete(jobPhotos).where(inArray(jobPhotos.fileId, failed));
    await dropFiles(ctx, failed);
  }
  return addJobPhoto(ctx, id, f);
}

/** POST /l/job/signature: the signature drawn for the sent version, replacing any drawn before. */
export async function startSignatureByLink(ctx: Ctx, { version, ...f }: In<typeof startJobSignature>) {
  const id = linkRecord(ctx, ACTION);
  await lockJob(ctx, id, 'approval', false);
  const estimate = await sentVersion(ctx, id, version);
  await dropSignature(ctx, estimate);
  const up = await jobSignatureFileService.startUpload(ctx, f);
  await serviceTx(ctx).update(estimates).set({ signatureFileId: up.id }).where(eq(estimates.id, estimate.id));
  return up;
}

/** POST /l/job/photos/confirm: every photo made so far goes to its check, and the signature drawn, if one waits. */
export async function confirmPhotosByLink(ctx: Ctx): Promise<Out<typeof confirmJobPhotos>> {
  const id = linkRecord(ctx, ACTION);
  const tx = serviceTx(ctx);
  await confirmPendingFiles(ctx, (await tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, id))).map((r) => r.id));
  const drawn = await tx.select({ id: estimates.signatureFileId }).from(estimates).where(and(eq(estimates.jobId, id), eq(estimates.status, 'sent')));
  await confirmPendingFiles(ctx, drawn.flatMap((r) => r.id ?? []), true);
  return {};
}

/** POST /l/job/decline: the customer's no to the version they saw, with a reason. */
export async function declineByLink(ctx: Ctx, { version, reason }: In<typeof declineJobLink>): Promise<Out<typeof declineJobLink>> {
  const id = linkRecord(ctx, ACTION);
  await lockJob(ctx, id, 'approval', false);
  await recordAnswer(ctx, id, version, 'link', { result: 'declined', reason });
  return {};
}

/** POST /l/job/approve: the customer's yes to the version they saw, with the name they typed. */
export async function approveByLink(ctx: Ctx, { version, name }: In<typeof approveJobLink>): Promise<Out<typeof approveJobLink>> {
  const id = linkRecord(ctx, ACTION);
  await lockJob(ctx, id, 'approval', false);
  await recordAnswer(ctx, id, version, 'link', { result: 'approved' }, name);
  return {};
}

/** POST /l/job/receipts: the payment receipts of the link's own job's bill, once handed back. */
export async function receiptsByLink(ctx: Ctx): Promise<Out<typeof viewJobReceipts>> {
  const [job] = await serviceTx(ctx).select({ deliveryId: jobs.deliveryId }).from(jobs).where(eq(jobs.id, linkRecord(ctx, ACTION)));
  if (job === undefined) throw new AppError('not_found', 'Not found');
  return { receipts: job.deliveryId === null ? [] : (await jobReceipts(ctx, job.deliveryId)).map((r) => ({ ...r, amount: roundMoney(r.amount) })) };
}
