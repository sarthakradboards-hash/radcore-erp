// The hand-back bill (ADR-011 §6; W8 RAD-187): the job's approved estimate as lib-sales' route-less quick bill. The parts leave the bay with the
// batches and serials the job's fitting transfer put there, the service lines move no stock, and a warranty line is billed at 0 and marked.
import { estimateLines, estimates, jobBills, jobParts, type jobs, serviceTx } from '@radcore/db/service';
import { dec, type In, type Out, percentString, quantityString, type Quantity, unitPriceString } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { jobBill } from '@radcore/lib-sales';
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

/**
 * Bills the job's approved estimate through the quick bill, from the bay, and records the bill on the job. With `partsOnly` (a job handed
 * back unrepaired) only the fitted parts are billed, and none fitted means no bill (null). The caller holds the job's lock.
 */
export async function billJob(ctx: Ctx, job: typeof jobs.$inferSelect, input: { businessDate: string; payments: In<typeof handBackRepaired>['payments'] }, partsOnly: boolean):
  Promise<Out<typeof handBackRepaired> | null> {
  const tx = serviceTx(ctx);
  const [approved] = await tx.select().from(estimates).where(and(eq(estimates.jobId, job.id), eq(estimates.status, 'approved'))).orderBy(desc(estimates.version)).limit(1);
  const all = approved === undefined ? [] : await tx.select().from(estimateLines).where(eq(estimateLines.estimateId, approved.id)).orderBy(asc(estimateLines.lineNo));
  const lines = partsOnly ? all.filter((l) => l.kind === 'part') : all;
  const fitted = new Map((await tx.select({ itemId: jobParts.itemId, transferId: jobParts.transferId }).from(jobParts)
    .where(and(eq(jobParts.jobId, job.id), isNotNull(jobParts.transferId)))).map((p) => [p.itemId, p.transferId ?? '']));
  if (partsOnly && fitted.size === 0) return null;
  if (lines.length === 0) throw new AppError('not_approved', 'This job has no approved estimate to bill');
  const bay = ctx.settings.get(BAY);
  if (bay === '' || job.partyId === null) throw new AppError('places_not_set', 'Set the service bay in settings before billing a job');
  const missing = [...new Set(lines.filter((l) => l.kind === 'part' && !fitted.has(l.itemId)).map((l) => l.itemId))];
  if (missing.length > 0) {
    const names = [...(await itemLabels(ctx, missing)).values()].map((l) => l.name).join(', ');
    throw new AppError('parts_not_fitted', `Fit these parts first: ${names}`);
  }
  const pools = new Map<string, Pool>();
  for (const [itemId, transferId] of fitted) pools.set(itemId, await fittedPicks(ctx, transferId, itemId));
  const bill = await jobBill(ctx, { partyId: job.partyId, businessDate: input.businessDate, locationId: bay, notes: `Job ${job.number ?? ''}`.trim(),
    lines: lines.map((l) => ({ itemId: l.itemId, qty: quantityString().parse(String(l.quantity)), rate: unitPriceString().parse(l.warranty ? '0' : l.rate),
      discountPercent: percentString().parse('0'), ...(l.kind === 'part' ? takeFrom(pools.get(l.itemId) ?? { batches: [], serials: [] }, l.quantity) : { batches: [], serials: [] }) })),
    payments: input.payments }, { warranty: lines.map((l) => l.warranty) });
  await tx.insert(jobBills).values({ jobId: job.id, orderId: bill.order.id, deliveryId: bill.delivery.id, invoiceId: bill.invoice.id });
  return bill;
}
