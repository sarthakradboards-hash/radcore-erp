// The hand-back bill (ADR-011 §6; W8 RAD-187): the job's approved estimate as lib-sales' route-less quick bill. The parts leave the bay with the
// batches and serials the job's fitting transfer put there, the service lines move no stock, and a warranty line is billed at 0 and marked.
import { estimateLines, estimates, jobParts, jobs, serviceTx } from '@radcore/db/service';
import { dec, type In, type Out, percentString, quantityString, type Quantity, unitPriceString } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { holdJobBill, jobBill } from '@radcore/lib-sales';
import { fittedPicks, itemLabels } from '@radcore/lib-stock';
import { and, asc, desc, eq, isNotNull } from 'drizzle-orm';
import type { handBackRepaired } from '../contract.ts';
import { BAY } from '../settings.ts';

type Pool = { batches: { batchId: string | null; qty: Quantity }[]; serials: string[] };

/** `count` pieces out of what the fitting put in the bay: the serials first, else the batches in order. */
function takeFrom(pool: Pool, count: number): Pool {
  const serials = pool.serials.splice(0, count);
  const batches: Pool['batches'] = [];
  let left = dec(String(count));
  while (serials.length === 0 && left.gt(0) && pool.batches[0] !== undefined) {
    const b = pool.batches[0];
    const part = dec(b.qty).lte(left) ? dec(b.qty) : left;
    batches.push({ batchId: b.batchId, qty: quantityString().parse(part.toFixed()) });
    left = left.minus(part);
    if (dec(b.qty).minus(part).gt(0)) b.qty = quantityString().parse(dec(b.qty).minus(part).toFixed()); else pool.batches.shift();
  }
  return { batches, serials };
}

type Payments = In<typeof handBackRepaired>['payments'];

const approvedLines = async (ctx: Ctx, jobId: string) => {
  const tx = serviceTx(ctx);
  const [approved] = await tx.select().from(estimates).where(and(eq(estimates.jobId, jobId), eq(estimates.status, 'approved'))).orderBy(desc(estimates.version)).limit(1);
  return approved === undefined ? [] : tx.select().from(estimateLines).where(eq(estimateLines.estimateId, approved.id)).orderBy(asc(estimateLines.lineNo));
};
const fittedOf = (ctx: Ctx, jobId: string) => serviceTx(ctx).select({ itemId: jobParts.itemId, transferId: jobParts.transferId, quantity: jobParts.quantity }).from(jobParts)
  .where(and(eq(jobParts.jobId, jobId), isNotNull(jobParts.transferId)));

/** The estimate's count wins: an item fitted in less than its lines add up to is neither called repaired nor billed short. */
async function refuseShort(ctx: Ctx, lines: Awaited<ReturnType<typeof approvedLines>>, kept: Awaited<ReturnType<typeof fittedOf>>): Promise<void> {
  const fittedCount = new Map(kept.map((p) => [p.itemId, p.quantity]));
  const missing = [...new Set(lines.filter((l) => l.kind === 'part'
    && lines.filter((m) => m.itemId === l.itemId).reduce((n, m) => n.plus(String(m.quantity)), dec('0')).gt(String(fittedCount.get(l.itemId) ?? 0))).map((l) => l.itemId))];
  if (missing.length === 0) return;
  const names = [...(await itemLabels(ctx, missing)).values()].map((l) => l.name).join(', ');
  throw new AppError('parts_not_fitted', `Fit these parts first: ${names}. Or change the estimate`);
}

/** Repair done waits for every part of the approved estimate: at ready there is no fitting them. */
export async function refuseUnfitted(ctx: Ctx, jobId: string): Promise<void> {
  await refuseShort(ctx, await approvedLines(ctx, jobId), await fittedOf(ctx, jobId));
}

/**
 * Makes the quick bill's input for the job's approved estimate through the quick bill, from the bay, and records the bill on the job. With `partsOnly` (a job handed
 * back unrepaired) only the fitted parts are billed, and none fitted means no bill (null). The caller holds the job's lock.
 */
async function billOf(ctx: Ctx, job: typeof jobs.$inferSelect, input: { businessDate: string; payments: Payments }, partsOnly: boolean) {
  const all = await approvedLines(ctx, job.id);
  const kept = await fittedOf(ctx, job.id);
  const fitted = new Map(kept.map((p) => [p.itemId, p.transferId ?? '']));
  // Unrepaired: only what was fitted, at the estimate's rate.
  const lines = partsOnly ? all.filter((l) => l.kind === 'part' && fitted.has(l.itemId)) : all;
  if (partsOnly && lines.length === 0) return null;
  if (lines.length === 0) throw new AppError('not_approved', 'This job has no approved estimate to bill');
  const bay = ctx.settings.get(BAY);
  if (bay === '' || job.partyId === null) throw new AppError('places_not_set', 'Set the service bay in settings before billing a job');
  await refuseShort(ctx, lines, kept);
  const pools = new Map<string, Pool>();
  for (const [itemId, transferId] of fitted) pools.set(itemId, await fittedPicks(ctx, transferId, itemId));
  return { bill: { partyId: job.partyId, businessDate: input.businessDate, locationId: bay, notes: `Job ${job.number ?? ''}`.trim(),
    lines: lines.map((l) => ({ itemId: l.itemId, qty: quantityString().parse(String(l.quantity)), rate: unitPriceString().parse(l.warranty ? '0' : l.rate),
      discountPercent: percentString().parse('0'), ...(l.kind === 'part' ? takeFrom(pools.get(l.itemId) ?? { batches: [], serials: [] }, l.quantity) : { batches: [], serials: [] }) })),
    payments: input.payments }, job: { warranty: lines.map((l) => l.warranty) } };
}

/** Bills it through the quick bill and records the order and delivery on the job. Null when an unrepaired job has no fitted part to bill. */
export async function billJob(ctx: Ctx, job: typeof jobs.$inferSelect, input: { businessDate: string; payments: Payments }, partsOnly: boolean):
  Promise<Out<typeof handBackRepaired> | null> {
  const made = await billOf(ctx, job, input, partsOnly);
  if (made === null) return null;
  const bill = await jobBill(ctx, made.bill, made.job);
  await serviceTx(ctx).update(jobs).set({ orderId: bill.order.id, deliveryId: bill.delivery.id }).where(eq(jobs.id, job.id));
  return bill;
}

/** Holds the same bill for its approval (RAD-231) and records its order on the job; the delivery comes at completion. */
export async function holdJobBillFor(ctx: Ctx, job: typeof jobs.$inferSelect, input: { businessDate: string; payments: Payments }, partsOnly: boolean) {
  const made = await billOf(ctx, job, input, partsOnly);
  if (made === null) throw new AppError('no_override_needed', 'This job has no parts to bill');
  const held = await holdJobBill(ctx, made.bill, made.job);
  await serviceTx(ctx).update(jobs).set({ orderId: held.orderId }).where(eq(jobs.id, job.id));
  return held;
}
