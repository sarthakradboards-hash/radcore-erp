// Hand-back and the steps around it (ADR-011 §2; W8 RAD-187): repair done, back to repair, hand back unrepaired, cancel and
// reopen. Every move locks the job first (§9) and goes through `moveJob`, which keeps the history row.
import { jobDiagnoses, jobParts, jobs, serviceTx } from '@radcore/db/service';
import { type In, moneyString, type Out } from '@radcore/lib-common';
import { holdPeriod } from '@radcore/lib-accounts';
import { AppError, type Ctx, today } from '@radcore/lib-platform';
import { and, eq, isNotNull } from 'drizzle-orm';
import { completeJobBill, dropJobBill, invoiceJobDelivery, jobBillHold, orderOfDelivery } from '@radcore/lib-sales';
import type { getJobWork, billJobAgain, cancelJob, changeEstimate, completeJobBill as completeBillRoute, dropBill, holdBill, handBackRepaired, handBackUnrepaired, markRepairDone, reopenJob, sendBackToRepair } from '../contract.ts';
import { billJob, holdJobBillFor, refuseUnfitted } from './job-bill.ts';
import { jobFor } from './jobs.ts';
import { jobWork as workOf, moveJob } from './work.ts';

/** The job, locked, if the person holds `key` for it (else not_found, as if there were none) and it is in one of `from`. A job whose bill is
 * held (RAD-231: `order_id` set, no delivery yet) refuses every move (`bill_held`), except the bill's own, which `held` says it needs (`not_held`). */
async function lock(ctx: Ctx, id: string, key: 'jobs:work' | 'jobs:hand_back' | 'jobs:cancel', from: readonly string[], held = false) {
  const [job] = await serviceTx(ctx).select().from(jobs).where(eq(jobs.id, id)).for('update');
  if (job === undefined || !ctx.can(key, key === 'jobs:work' ? { owner: job.technicianId ?? '' } : undefined)) throw new AppError('not_found', 'There is no such job');
  if (!from.includes(job.status)) {
    throw new AppError('wrong_status', `This job is ${job.status.replaceAll('_', ' ')}: this applies only in ${from.join(' or ').replaceAll('_', ' ')}`);
  }
  // Held is the hold's own row: a reopened job keeps its first bill's delivery, so a missing delivery proves nothing.
  const isHeld = job.orderId !== null && await jobBillHold(ctx, job.orderId) !== null;
  if (isHeld && !held) throw new AppError('bill_held', 'This job’s bill is waiting for approval: complete it or drop it first');
  if (held && !isHeld) throw new AppError('not_held', 'This job has no held bill');
  return job;
}

/** POST /jobs/:id/repair-done. */
export async function repairDone(ctx: Ctx, { id }: In<typeof markRepairDone>): Promise<Out<typeof markRepairDone>> {
  await lock(ctx, id, 'jobs:work', ['repair']);
  await refuseUnfitted(ctx, id);
  await moveJob(ctx, id, 'repair', { status: 'ready', outcome: 'repaired' }, null);
  return {};
}

/** POST /jobs/:id/back-to-repair. */
export async function backToRepair(ctx: Ctx, { id, reason }: In<typeof sendBackToRepair>): Promise<Out<typeof sendBackToRepair>> {
  await lock(ctx, id, 'jobs:work', ['ready']);
  await moveJob(ctx, id, 'ready', { status: 'repair', outcome: null }, reason);
  return {};
}

/** POST /jobs/:id/change-estimate: the job goes back to be priced; the approved version counts until a new one is approved. */
export async function backToEstimate(ctx: Ctx, { id, reason }: In<typeof changeEstimate>): Promise<Out<typeof changeEstimate>> {
  const job = await lock(ctx, id, 'jobs:work', ['repair', 'parts']);
  await moveJob(ctx, id, job.status, { status: 'quote' }, reason);
  return {};
}

/** POST /jobs/:id/return: only a job that was not repaired, with nothing to pay unless parts were fitted, which are billed. */
export async function returnUnrepaired(ctx: Ctx, { id, businessDate, payments }: In<typeof handBackUnrepaired>): Promise<Out<typeof handBackUnrepaired>> {
  // The period first, then the job (ADR-011 §9.1).
  await holdPeriod(ctx, businessDate ?? today());
  const job = await lock(ctx, id, 'jobs:hand_back', ['ready']);
  if (job.outcome !== 'not_repaired') throw new AppError('was_repaired', 'This job was repaired: it is handed back with its bill');
  const bill = await billJob(ctx, job, { businessDate: businessDate ?? today(), payments }, true);
  await moveJob(ctx, id, 'ready', { status: 'returned' }, null);
  return { invoice: bill?.invoice ?? null };
}

/** POST /jobs/:id/bill-again: the job's delivery invoiced again once its invoice was cancelled. */
export async function billAgainNow(ctx: Ctx, { id, businessDate }: In<typeof billJobAgain>): Promise<Out<typeof billJobAgain>> {
  await holdPeriod(ctx, businessDate);
  const job = await lock(ctx, id, 'jobs:hand_back', ['handed_back', 'returned']);
  if (job.deliveryId === null) throw new AppError('wrong_status', 'This job has no bill to make again');
  const { id: invoiceId, number, total } = await invoiceJobDelivery(ctx, { deliveryId: job.deliveryId, businessDate });
  return { invoice: { id: invoiceId, number }, total: moneyString().parse(total) };
}

/** POST /jobs/:id/hand-back: a repaired job, billed from its approved estimate and paid as the customer pays now. */
export async function handBack(ctx: Ctx, { id, businessDate, payments }: In<typeof handBackRepaired>): Promise<Out<typeof handBackRepaired>> {
  // The period first, then the job (ADR-011 §9.1).
  await holdPeriod(ctx, businessDate);
  const job = await lock(ctx, id, 'jobs:hand_back', ['ready']);
  if (job.outcome !== 'repaired') throw new AppError('not_repaired', 'This job was not repaired: it is handed back unrepaired');
  const bill = await billJob(ctx, job, { businessDate, payments }, false);
  if (bill === null) throw new Error('a repaired job always has a bill');
  await moveJob(ctx, id, 'ready', { status: 'handed_back' }, null);
  return bill;
}

/** POST /jobs/:id/cancel. */
export async function cancel(ctx: Ctx, { id, reason }: In<typeof cancelJob>): Promise<Out<typeof cancelJob>> {
  const job = await lock(ctx, id, 'jobs:cancel', ['diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready']);
  // A part fitted from stock sits in the bay until it is billed; cancelling would strand it (ADR-011 §6).
  const [fitted] = await serviceTx(ctx).select({ id: jobParts.id }).from(jobParts).where(and(eq(jobParts.jobId, id), isNotNull(jobParts.transferId))).limit(1);
  if (fitted !== undefined) throw new AppError('parts_fitted', 'A part is fitted to this job, so it can’t be cancelled');
  await moveJob(ctx, id, job.status, { status: 'cancelled', outcome: null }, reason);
  return {};
}

/** POST /jobs/:id/reopen: back to `quote` if it was diagnosed, else `diagnosis`. A job handed back unrepaired (`returned`) reopens too; a repaired one is billed and never does. */
export async function reopen(ctx: Ctx, { id, reason }: In<typeof reopenJob>): Promise<Out<typeof reopenJob>> {
  const job = await lock(ctx, id, 'jobs:cancel', ['returned', 'cancelled']);
  const [diagnosed] = await serviceTx(ctx).select({ id: jobDiagnoses.jobId }).from(jobDiagnoses).where(eq(jobDiagnoses.jobId, id));
  await moveJob(ctx, id, job.status, { status: diagnosed === undefined ? 'diagnosis' : 'quote', outcome: null }, reason);
  return {};
}

/** POST /jobs/:id/bill/hold: the hand-back bill, held for its approval as the counter's quick bill is; the job stays `ready`. */
export async function holdBillOn(ctx: Ctx, { id, businessDate, payments }: In<typeof holdBill>): Promise<Out<typeof holdBill>> {
  await holdPeriod(ctx, businessDate);
  const job = await lock(ctx, id, 'jobs:hand_back', ['ready']);
  return holdJobBillFor(ctx, job, { businessDate, payments }, job.outcome !== 'repaired');
}

/** POST /jobs/:id/bill/complete: the approved bill sold as held, and the job handed back (`returned` if it was not repaired). */
export async function completeBillOn(ctx: Ctx, { id, businessDate, approvalCodes }: In<typeof completeBillRoute>): Promise<Out<typeof completeBillRoute>> {
  await holdPeriod(ctx, businessDate);
  const job = await lock(ctx, id, 'jobs:hand_back', ['ready'], true);
  const bill = await completeJobBill(ctx, { orderId: job.orderId ?? '', businessDate, approvalCodes });
  await serviceTx(ctx).update(jobs).set({ deliveryId: bill.delivery.id }).where(eq(jobs.id, id));
  await moveJob(ctx, id, 'ready', { status: job.outcome === 'repaired' ? 'handed_back' : 'returned' }, null);
  return bill;
}

/** POST /jobs/:id/bill/drop: the held bill thrown away (its request withdrawn), so the job can be billed again another way. */
export async function dropBillOn(ctx: Ctx, { id }: In<typeof dropBill>): Promise<Out<typeof dropBill>> {
  const job = await lock(ctx, id, 'jobs:hand_back', ['ready'], true);
  // Back to the job's earlier bill's order, if it has one: its link isn't lost.
  await serviceTx(ctx).update(jobs).set({ orderId: job.deliveryId === null ? null : await orderOfDelivery(ctx, job.deliveryId) }).where(eq(jobs.id, id));
  await dropJobBill(ctx, job.orderId ?? '');
  return {};
}

/** GET /jobs/:id/work: the job's work, with its held bill (RAD-231) and where its approval stands, for anyone who reads the job; `orderId` is null unless the reader may complete or drop it. */
export async function jobWork(ctx: Ctx, input: In<typeof getJobWork>): Promise<Out<typeof getJobWork>> {
  const work = await workOf(ctx, input);
  const job = await jobFor(ctx, input.id);
  const hold = job.orderId === null ? null : await jobBillHold(ctx, job.orderId);
  return { ...work, bill: job.orderId === null || hold === null ? null : { orderId: hold.actable ? job.orderId : null, state: hold.state, cards: hold.cards } };
}
