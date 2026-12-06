// Hand-back and the steps around it (ADR-011 §2; W8 RAD-187): repair done, back to repair, hand back unrepaired, cancel and
// reopen. Every move locks the job first (§9) and goes through `moveJob`, which keeps the history row.
import { jobDiagnoses, jobParts, jobs, serviceTx } from '@radcore/db/service';
import { type In, moneyString, type Out } from '@radcore/lib-common';
import { holdPeriod } from '@radcore/lib-accounts';
import { AppError, type Ctx, today } from '@radcore/lib-platform';
import { and, eq, isNotNull } from 'drizzle-orm';
import { invoiceJobDelivery } from '@radcore/lib-sales';
import type { billJobAgain, cancelJob, handBackRepaired, handBackUnrepaired, markRepairDone, reopenJob, sendBackToRepair } from '../contract.ts';
import { billJob } from './job-bill.ts';
import { moveJob } from './work.ts';

/** The job, locked, if the person holds `key` for it (else not_found, as if there were none) and it is in one of `from`. */
async function lock(ctx: Ctx, id: string, key: 'jobs:work' | 'jobs:hand_back' | 'jobs:cancel', from: readonly string[]) {
  const [job] = await serviceTx(ctx).select().from(jobs).where(eq(jobs.id, id)).for('update');
  if (job === undefined || !ctx.can(key, key === 'jobs:work' ? { owner: job.technicianId ?? '' } : undefined)) throw new AppError('not_found', 'There is no such job');
  if (!from.includes(job.status)) {
    throw new AppError('wrong_status', `This job is ${job.status.replaceAll('_', ' ')}: this applies only in ${from.join(' or ').replaceAll('_', ' ')}`);
  }
  return job;
}

/** POST /jobs/:id/repair-done. */
export async function repairDone(ctx: Ctx, { id }: In<typeof markRepairDone>): Promise<Out<typeof markRepairDone>> {
  await lock(ctx, id, 'jobs:work', ['repair']);
  await moveJob(ctx, id, 'repair', { status: 'ready', outcome: 'repaired' }, null);
  return {};
}

/** POST /jobs/:id/back-to-repair. */
export async function backToRepair(ctx: Ctx, { id, reason }: In<typeof sendBackToRepair>): Promise<Out<typeof sendBackToRepair>> {
  await lock(ctx, id, 'jobs:work', ['ready']);
  await moveJob(ctx, id, 'ready', { status: 'repair', outcome: null }, reason);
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
