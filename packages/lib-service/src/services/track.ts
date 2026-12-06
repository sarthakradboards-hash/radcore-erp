// A job's tracking link (ADR-011 §7; W5 RAD-184): made under jobs:share, shows the status and the estimate sent, and takes the
// customer's decline. The link's own job is the only one it reads or writes (`linkRecord`), and it shows no staff name or cost.
import { estimateLines, estimates, jobs, serviceTx } from '@radcore/db/service';
import { lineAmount, roundMoney, sum, type In, type Out } from '@radcore/lib-common';
import { AppError, createLink, type Ctx, linkMaxDays, linkRecord, linkUrl } from '@radcore/lib-platform';
import { jobReceipts } from '@radcore/lib-sales';
import { itemLabels } from '@radcore/lib-stock';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { viewJobReceipts, approveJobLink, declineJobLink, shareJob, viewJobLink } from '../contract.ts';
import { TRACK_LINK_DAYS } from '../settings.ts';
import { lockJob, recordAnswer } from './estimates.ts';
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

/** POST /l/job (a `service.track` link): the link's own job. */
export async function jobByLink(ctx: Ctx): Promise<Out<typeof viewJobLink>> {
  const id = linkRecord(ctx, ACTION);
  const tx = serviceTx(ctx);
  const [job] = await tx.select({ number: jobs.number, status: jobs.status, outcome: jobs.outcome }).from(jobs).where(eq(jobs.id, id));
  if (job === undefined) throw new AppError('not_found', 'Not found');
  // The estimate is shown only while it waits for an answer (sent, the job in approval).
  const [sent] = job.status !== 'approval' ? [] : await tx.select().from(estimates).where(and(eq(estimates.jobId, id), eq(estimates.status, 'sent'))).orderBy(desc(estimates.version)).limit(1);
  const lines = sent === undefined ? [] : await tx.select().from(estimateLines).where(eq(estimateLines.estimateId, sent.id)).orderBy(asc(estimateLines.lineNo));
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  const shown = lines.map((l) => ({ lineNo: l.lineNo, name: labels.get(l.itemId)?.name ?? '', count: l.quantity, rate: l.rate, amount: lineAmount(String(l.quantity), l.rate) }));
  return { number: job.number, status: job.status, outcome: job.outcome as Out<typeof viewJobLink>['outcome'],
    estimate: sent === undefined ? null : { version: sent.version, lines: shown, total: roundMoney(sum(shown.map((l) => l.amount))) } };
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
