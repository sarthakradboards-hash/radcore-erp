// Parts on order and fitted (ADR-011 §2, §6, §9; W6 RAD-185): an order with its expected date, received or cancelled, the job
// waiting in `parts` while any is open, and a part fitted by issuing it from the parts store to the bay through lib-stock's
// route-less transfer. Every write takes the period (when it posts), then the job, first (§9).
import { estimateLines, estimates, jobParts, jobs, partWaits, serviceParts, serviceTx } from '@radcore/db/service';
import { Decimal, dec, quantityString, sum, type In, type Out, type Quantity } from '@radcore/lib-common';
import { holdPeriod } from '@radcore/lib-accounts';
import { AppError, listScope, today, type Ctx } from '@radcore/lib-platform';
import { itemLabels, onHand, transferForJob } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { cancelJobPartOrder, fitJobPart, getJobSupply, listBlockedOnParts, orderJobPart, receiveJobPart, resumeJobRepair } from '../contract.ts';
import { BAY, PARTS_PLACE } from '../settings.ts';
import { jobFor, rowsOf } from './jobs.ts';
import { moveJob, workOn } from './work.ts';

const OPEN = ['diagnosis', 'quote', 'approval', 'repair', 'parts'] as const;

/** How many pieces of one part the estimate's lines name. */
const pieces = (lines: readonly { quantity: unknown }[]): number => sum(lines.map(({ quantity: n }) => String(n))).toNumber();

type Order = Out<typeof getJobSupply>['orders'][number];
/** The orders as a screen shows them, each with its part's name and whether it is late. */
async function shown(ctx: Ctx, rows: readonly (typeof partWaits.$inferSelect)[]): Promise<Order[]> {
  const labels = await itemLabels(ctx, rows.map((r) => r.itemId));
  return rows.map((r) => ({ id: r.id, itemId: r.itemId, sku: labels.get(r.itemId)?.sku ?? '', name: labels.get(r.itemId)?.name ?? '', count: r.quantity,
    expectedOn: r.expectedOn, status: r.status as Order['status'], late: r.status === 'on_order' && r.expectedOn !== null && r.expectedOn < today() }));
}

/** GET /jobs/:id/supply. */
export async function jobSupply(ctx: Ctx, { id }: In<typeof getJobSupply>): Promise<Out<typeof getJobSupply>> {
  await jobFor(ctx, id);
  const tx = serviceTx(ctx);
  const orders = await tx.select().from(partWaits).where(eq(partWaits.jobId, id)).orderBy(desc(partWaits.createdAt), desc(partWaits.id));
  const [approved] = await tx.select().from(estimates).where(and(eq(estimates.jobId, id), eq(estimates.status, 'approved'))).orderBy(desc(estimates.version)).limit(1);
  const lines = approved === undefined ? [] : await tx.select().from(estimateLines).where(and(eq(estimateLines.estimateId, approved.id), eq(estimateLines.kind, 'part')))
    .orderBy(asc(estimateLines.lineNo));
  const fittedIds = new Set((await tx.select({ itemId: jobParts.itemId }).from(jobParts).where(and(eq(jobParts.jobId, id), isNotNull(jobParts.transferId)))).map((p) => p.itemId));
  const itemIds = [...new Set(lines.map((l) => l.itemId ?? ''))];
  const labels = await itemLabels(ctx, itemIds);
  return {
    orders: await shown(ctx, orders),
    fit: itemIds.map((itemId) => ({ itemId, sku: labels.get(itemId)?.sku ?? '', name: labels.get(itemId)?.name ?? '',
      count: pieces(lines.filter((l) => l.itemId === itemId)), fitted: fittedIds.has(itemId) })),
  };
}

/** With no order left open, a job waiting in `parts` goes back to repair. */
async function resumeIfClear(ctx: Ctx, job: typeof jobs.$inferSelect): Promise<void> {
  if (job.status !== 'parts') return;
  const [open] = await serviceTx(ctx).select({ id: partWaits.id }).from(partWaits).where(and(eq(partWaits.jobId, job.id), eq(partWaits.status, 'on_order'))).limit(1);
  if (open === undefined) await moveJob(ctx, job.id, 'parts', { status: 'repair' }, null);
}

/** POST /jobs/:id/orders. */
export async function orderPart(ctx: Ctx, { id, itemId, count, expectedOn }: In<typeof orderJobPart>): Promise<Out<typeof orderJobPart>> {
  const job = await workOn(ctx, id, OPEN);
  const tx = serviceTx(ctx);
  const [part] = await tx.select({ itemId: serviceParts.itemId }).from(serviceParts)
    .where(and(eq(serviceParts.itemId, itemId), eq(serviceParts.active, true), eq(serviceParts.productTypeId, job.productTypeId ?? '')));
  if (part === undefined) throw new AppError('not_a_part', 'Pick a part of this job’s product type from the catalog', [{ path: ['itemId'], code: 'not_a_part', message: 'Pick a part from the list' }]);
  // A double press, or a second order for a part still on its way: the first is received or cancelled before another.
  const [open] = await tx.select({ id: partWaits.id }).from(partWaits).where(and(eq(partWaits.jobId, id), eq(partWaits.itemId, itemId), eq(partWaits.status, 'on_order')));
  if (open !== undefined) throw new AppError('already_ordered', 'That part is already on order for this job', [{ path: ['itemId'], code: 'already_ordered', message: 'It is already on order' }]);
  const [made] = await tx.insert(partWaits).values({ jobId: id, itemId, quantity: count, expectedOn }).returning({ id: partWaits.id });
  if (made === undefined) throw new Error('the order was not stored');
  if (job.status === 'repair') await moveJob(ctx, id, 'repair', { status: 'parts' }, null);
  return { id: made.id };
}

/** Closes one open order as `status`, and resumes the job if it was the last. */
async function closeOrder(ctx: Ctx, id: string, orderId: string, status: 'received' | 'cancelled'): Promise<void> {
  const job = await workOn(ctx, id, OPEN);
  const [closed] = await serviceTx(ctx).update(partWaits).set({ status, closedAt: new Date() })
    .where(and(eq(partWaits.id, orderId), eq(partWaits.jobId, id), eq(partWaits.status, 'on_order'))).returning({ id: partWaits.id });
  if (closed === undefined) throw new AppError('wrong_status', 'That order is not open');
  await resumeIfClear(ctx, job);
}

/** POST /jobs/:id/orders/:orderId/receive. */
export async function receivePart(ctx: Ctx, { id, orderId }: In<typeof receiveJobPart>): Promise<Out<typeof receiveJobPart>> {
  await closeOrder(ctx, id, orderId, 'received');
  return {};
}

/** POST /jobs/:id/orders/:orderId/cancel. */
export async function cancelPartOrder(ctx: Ctx, { id, orderId }: In<typeof cancelJobPartOrder>): Promise<Out<typeof cancelJobPartOrder>> {
  await closeOrder(ctx, id, orderId, 'cancelled');
  return {};
}

/** POST /jobs/:id/resume. */
export async function resumeRepair(ctx: Ctx, { id }: In<typeof resumeJobRepair>): Promise<Out<typeof resumeJobRepair>> {
  await workOn(ctx, id, ['parts']);
  await moveJob(ctx, id, 'parts', { status: 'repair' }, null);
  return {};
}

/** The batches to take `qty` from at `place`, oldest batch number first, when the technician named none (a part isn't picked by batch). */
async function oldestBatches(ctx: Ctx, itemId: string, place: string, qty: Quantity): Promise<{ batchId: string | null; qty: Quantity }[]> {
  let left = dec(qty);
  const taken: { batchId: string | null; qty: Quantity }[] = [];
  for (const b of (await onHand(ctx, { itemId, locationId: place, limit: 1 })).batches) {
    if (left.lte(0)) break;
    const part = Decimal.min(left, dec(b.qty));
    if (part.gt(0)) taken.push({ batchId: b.batchId, qty: quantityString().parse(part.toFixed()) });
    left = left.minus(part);
  }
  return taken;
}

/** POST /jobs/:id/fit: the part's whole approved quantity, issued through the stock engine; the job keeps it, and it is never deleted. */
export async function fitPart(ctx: Ctx, { id, itemId, batches, serials }: In<typeof fitJobPart>): Promise<Out<typeof fitJobPart>> {
  const [store, bay] = [ctx.settings.get(PARTS_PLACE), ctx.settings.get(BAY)];
  if (store === '' || bay === '') throw new AppError('places_not_set', 'Set the parts store and the service bay in settings before fitting parts');
  const businessDate = today();
  await holdPeriod(ctx, businessDate);
  const job = await workOn(ctx, id, ['repair', 'parts']);
  const tx = serviceTx(ctx);
  const [approved] = await tx.select().from(estimates).where(and(eq(estimates.jobId, id), eq(estimates.status, 'approved'))).orderBy(desc(estimates.version)).limit(1);
  const lines = approved === undefined ? [] : await tx.select().from(estimateLines).where(and(eq(estimateLines.estimateId, approved.id), eq(estimateLines.itemId, itemId)));
  const count = pieces(lines);
  if (lines.length === 0) throw new AppError('not_approved', 'Only a part on the approved estimate can be fitted');
  const [kept] = await tx.select({ transferId: jobParts.transferId }).from(jobParts).where(and(eq(jobParts.jobId, id), eq(jobParts.itemId, itemId)));
  if (kept?.transferId != null) throw new AppError('already_fitted', 'This part is already fitted');
  const qty = quantityString().parse(String(count));
  const moved = await transferForJob(ctx, { fromId: store, toId: bay, businessDate, reason: `Fitted to job ${job.number ?? ''}`.trim(),
    lines: [{ itemId, qty, batches: batches.length > 0 || serials.length > 0 ? batches : await oldestBatches(ctx, itemId, store, qty), serials }] });
  await tx.insert(jobParts).values({ jobId: id, itemId, quantity: count, transferId: moved.id })
    .onConflictDoUpdate({ target: [jobParts.jobId, jobParts.itemId], set: { quantity: count, transferId: moved.id } });
  return { number: moved.number };
}

/** GET /jobs/blocked-on-parts. */
export async function blockedOnParts(ctx: Ctx): Promise<Out<typeof listBlockedOnParts>> {
  const tx = serviceTx(ctx);
  const rows = await tx.select().from(jobs).where(and(eq(jobs.status, 'parts'), listScope(ctx, 'jobs:read', jobs.technicianId))).orderBy(asc(jobs.createdAt), asc(jobs.id)).limit(500);
  const waits = rows.length === 0 ? [] : await tx.select().from(partWaits).where(and(inArray(partWaits.jobId, rows.map((r) => r.id)), eq(partWaits.status, 'on_order')))
    .orderBy(asc(partWaits.createdAt));
  const orders = await shown(ctx, waits);
  const heads = await rowsOf(ctx, rows);
  return { jobs: heads.map((h) => {
    const mine = orders.filter((_, n) => waits[n]?.jobId === h.id);
    return { id: h.id, number: h.number, customer: h.customer, model: h.model, late: mine.some((o) => o.late), orders: mine };
  }) };
}
