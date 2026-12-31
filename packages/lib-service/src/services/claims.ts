// Supplier warranty claims (ADR-011 §9, §10; W12 RAD-191): a fitted part of a warranty job claimed back from its supplier, never more
// than was fitted less what other claims took; the supplier's credit booked from its own note through lib-purchasing's route-less
// credit service. Lock order (§9): the period (when booking), then the jobs by id, then the claim; a cancel locks only the claim.
import { after, jobParts, jobs, serviceTx, warrantyClaimLines, warrantyClaims } from '@radcore/db/service';
import { holdPeriod } from '@radcore/lib-accounts';
import { formatDate, type In, type Out, type Quantity, type Money } from '@radcore/lib-common';
import { AppError, cursorOf, DATED_PAGE_KEY, pageRows, today, type Ctx } from '@radcore/lib-platform';
import { buyingFrom, postSupplierCredit, supplierCreditsOf, supplierNames } from '@radcore/lib-purchasing';
import { itemLabels } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import type { bookClaimCredit, cancelWarrantyClaim, createWarrantyClaim, listClaimableParts, listWarrantyClaims } from '../contract.ts';

const refuse = (code: string, message: string, path: (string | number)[] = []) => new AppError(code, message, path.length === 0 ? undefined : [{ path, code, message }]);

/** What each job part's live claims (open or credited) already took. */
async function claimedOf(ctx: Ctx, partIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (partIds.length === 0) return out;
  const rows = await serviceTx(ctx).select({ part: warrantyClaimLines.jobPartId, count: warrantyClaimLines.count }).from(warrantyClaimLines)
    .innerJoin(warrantyClaims, eq(warrantyClaims.id, warrantyClaimLines.claimId))
    .where(and(inArray(warrantyClaimLines.jobPartId, [...partIds]), ne(warrantyClaims.status, 'cancelled')));
  for (const r of rows) out.set(r.part, (out.get(r.part) ?? 0) + r.count);
  return out;
}

/** The jobs these parts belong to, locked in id order (§9). */
async function lockJobs(ctx: Ctx, ids: readonly string[]) {
  if (!ctx.can('warranty_claims:write')) throw new AppError('forbidden', 'You may not work with warranty claims');
  return serviceTx(ctx).select({ id: jobs.id }).from(jobs).where(inArray(jobs.id, [...new Set(ids)])).orderBy(asc(jobs.id)).for('update');
}

/** GET /warranty-claims/claimable. */
export async function claimableParts(ctx: Ctx): Promise<Out<typeof listClaimableParts>> {
  if (!ctx.can('warranty_claims:write')) throw new AppError('forbidden', 'You may not work with warranty claims');
  const rows = await serviceTx(ctx).select({ jobId: jobs.id, number: jobs.number, jobPartId: jobParts.id, itemId: jobParts.itemId, fitted: jobParts.quantity })
    .from(jobParts).innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(and(eq(jobs.warranty, 'warranty'), isNotNull(jobParts.transferId))).orderBy(desc(jobs.number), asc(jobParts.id));
  const taken = await claimedOf(ctx, rows.map((r) => r.jobPartId));
  const labels = await itemLabels(ctx, rows.map((r) => r.itemId));
  return { parts: rows.flatMap((r) => {
    const left = r.fitted - (taken.get(r.jobPartId) ?? 0);
    return left > 0 ? [{ jobId: r.jobId, number: r.number, jobPartId: r.jobPartId, sku: labels.get(r.itemId)?.sku ?? '', name: labels.get(r.itemId)?.name ?? '',
      fitted: r.fitted, left }] : [];
  }) };
}

/** POST /warranty-claims. */
export async function createClaim(ctx: Ctx, { supplierId, notes, lines }: In<typeof createWarrantyClaim>): Promise<Out<typeof createWarrantyClaim>> {
  if (!ctx.can('warranty_claims:write')) throw new AppError('forbidden', 'You may not work with warranty claims');
  await buyingFrom(ctx, supplierId, { goods: true });
  // Lock the parts' jobs first (§9), then read what they hold.
  await lockJobs(ctx, (await serviceTx(ctx).select({ jobId: jobParts.jobId }).from(jobParts).where(inArray(jobParts.id, lines.map((l) => l.jobPartId)))).map((p) => p.jobId));
  const parts = await serviceTx(ctx).select({ id: jobParts.id, jobId: jobParts.jobId, fitted: jobParts.quantity, transferId: jobParts.transferId, warranty: jobs.warranty })
    .from(jobParts).innerJoin(jobs, eq(jobs.id, jobParts.jobId)).where(and(inArray(jobParts.id, lines.map((l) => l.jobPartId))));
  const taken = await claimedOf(ctx, parts.map((p) => p.id));
  for (const [n, l] of lines.entries()) {
    const p = parts.find((x) => x.id === l.jobPartId);
    if (p === undefined) throw refuse('not_fitted', 'That part is not on a job', ['lines', n, 'jobPartId']);
    if (p.transferId === null) throw refuse('not_fitted', 'That part has not been fitted', ['lines', n, 'jobPartId']);
    if (p.warranty !== 'warranty') throw refuse('not_warranty', 'That job is not under warranty', ['lines', n, 'jobPartId']);
    if (lines.findIndex((x) => x.jobPartId === l.jobPartId) !== n) throw refuse('part_twice', 'A claim names a part once', ['lines', n, 'jobPartId']);
    if (l.count > p.fitted - (taken.get(p.id) ?? 0)) {
      throw refuse('over_fitted', `Only ${p.fitted - (taken.get(p.id) ?? 0)} of that part can still be claimed`, ['lines', n, 'count']);
    }
  }
  const tx = serviceTx(ctx);
  const [claim] = await tx.insert(warrantyClaims).values({ supplierId, claimedOn: today(), notes }).returning({ id: warrantyClaims.id });
  if (claim === undefined) throw new Error('the claim was not stored');
  await tx.insert(warrantyClaimLines).values(lines.map((l) => ({ claimId: claim.id, jobPartId: l.jobPartId, count: l.count })));
  return { id: claim.id };
}

/** POST /warranty-claims/:id/cancel. */
export async function cancelClaim(ctx: Ctx, { id }: In<typeof cancelWarrantyClaim>): Promise<Out<typeof cancelWarrantyClaim>> {
  const [done] = await serviceTx(ctx).update(warrantyClaims).set({ status: 'cancelled' }).where(and(eq(warrantyClaims.id, id), eq(warrantyClaims.status, 'open')))
    .returning({ id: warrantyClaims.id });
  if (done === undefined) throw new AppError('wrong_status', 'Only an open claim can be cancelled');
  return {};
}

/** POST /warranty-claims/:id/credit. */
export async function bookCredit(ctx: Ctx, { id, businessDate, noteNumber, noteDate, fileId, rates }: In<typeof bookClaimCredit>): Promise<Out<typeof bookClaimCredit>> {
  await holdPeriod(ctx, businessDate);
  const tx = serviceTx(ctx);
  const seen = await tx.select({ jobId: jobParts.jobId }).from(warrantyClaimLines).innerJoin(jobParts, eq(jobParts.id, warrantyClaimLines.jobPartId))
    .where(eq(warrantyClaimLines.claimId, id));
  await lockJobs(ctx, seen.map((s) => s.jobId));
  const [claim] = await tx.select().from(warrantyClaims).where(eq(warrantyClaims.id, id)).for('update');
  if (claim === undefined) throw new AppError('not_found', 'There is no such claim');
  if (claim.status !== 'open') throw new AppError('wrong_status', `This claim is ${claim.status}`);
  if (businessDate < claim.claimedOn) throw refuse('date_before_source', `The claim was made on ${formatDate(claim.claimedOn)}`, ['businessDate']);
  const lines = await tx.select({ jobPartId: warrantyClaimLines.jobPartId, count: warrantyClaimLines.count, itemId: jobParts.itemId }).from(warrantyClaimLines)
    .innerJoin(jobParts, eq(jobParts.id, warrantyClaimLines.jobPartId)).where(eq(warrantyClaimLines.claimId, id)).orderBy(asc(warrantyClaimLines.id));
  if (rates.length !== lines.length || lines.some((l) => rates.filter((r) => r.jobPartId === l.jobPartId).length !== 1)) {
    throw refuse('rates_mismatch', 'Give one rate for each part on the claim', ['rates']);
  }
  const credit = await postSupplierCredit(ctx, { supplierId: claim.supplierId, businessDate, noteNumber, noteDate, fileId,
    lines: lines.map((l) => ({ itemId: l.itemId, qty: String(l.count) as Quantity, rate: rates.find((r) => r.jobPartId === l.jobPartId)?.rate ?? '0' })) });
  await tx.update(warrantyClaims).set({ status: 'credited', creditId: credit.id }).where(eq(warrantyClaims.id, id));
  return { total: credit.total as Money };
}

/** GET /warranty-claims: newest first, a page at a time. */
export async function claimsList(ctx: Ctx, { filter: { status, supplierId }, after: cursor, limit }: In<typeof listWarrantyClaims>): Promise<Out<typeof listWarrantyClaims>> {
  if (!ctx.can('warranty_claims:write')) throw new AppError('forbidden', 'You may not work with warranty claims');
  const tx = serviceTx(ctx);
  const key = cursorOf(DATED_PAGE_KEY, cursor);
  const rows = await tx.select().from(warrantyClaims).where(and(
    status === undefined ? undefined : eq(warrantyClaims.status, status),
    supplierId === undefined ? undefined : eq(warrantyClaims.supplierId, supplierId),
    after([warrantyClaims.claimedOn, warrantyClaims.createdAt, warrantyClaims.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(warrantyClaims.claimedOn), desc(warrantyClaims.createdAt), desc(warrantyClaims.id)).limit(limit + 1);
  const { page: claims, next } = pageRows(rows, limit, (c) => ({ date: c.claimedOn, at: c.createdAt, id: c.id }));
  if (claims.length === 0) return { items: [], next };
  const lines = await tx.select({ claimId: warrantyClaimLines.claimId, jobPartId: warrantyClaimLines.jobPartId, count: warrantyClaimLines.count,
    jobId: jobParts.jobId, itemId: jobParts.itemId, number: jobs.number }).from(warrantyClaimLines)
    .innerJoin(jobParts, eq(jobParts.id, warrantyClaimLines.jobPartId)).innerJoin(jobs, eq(jobs.id, jobParts.jobId))
    .where(and(inArray(warrantyClaimLines.claimId, claims.map((c) => c.id)))).orderBy(asc(warrantyClaimLines.id));
  const labels = await itemLabels(ctx, lines.map((l) => l.itemId));
  const names = await supplierNames(ctx, claims.map((c) => c.supplierId));
  const credits = await supplierCreditsOf(ctx, claims.flatMap((c) => (c.creditId === null ? [] : [c.creditId])));
  return { next, items: claims.map((c) => ({ id: c.id, supplierId: c.supplierId, supplier: names.get(c.supplierId) ?? '', claimedOn: c.claimedOn,
    status: c.status as 'open' | 'credited' | 'cancelled', notes: c.notes,
    lines: lines.filter((l) => l.claimId === c.id).map((l) => ({ jobPartId: l.jobPartId, jobId: l.jobId, number: l.number, sku: labels.get(l.itemId)?.sku ?? '',
      name: labels.get(l.itemId)?.name ?? '', count: l.count })),
    credit: c.creditId === null ? null : credits.get(c.creditId) ?? null })) };
}
