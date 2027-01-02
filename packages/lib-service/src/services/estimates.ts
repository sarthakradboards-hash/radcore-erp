// Estimates (ADR-011 §2, §7, §9; W5 RAD-184): a job in `quote` is priced, sent (frozen, with a hash of what the customer
// is shown), revised, answered or found not worth repairing. Every write locks the job first (§9) and moves it with a
// conditional update. Only here are prices: a warranty line costs 0 (§4).
import { createHash } from 'node:crypto';
import { estimateLines, estimates, jobEvents, jobParts, jobs, partWaits, serviceParts, serviceTx } from '@radcore/db/service';
import { dec, lineAmount, percentString, quantityString, roundMoney, sum, unitPriceString, type In, type Out } from '@radcore/lib-common';
import { AppError, type Ctx, readyFile, rekeyFiles, storeKeys, today } from '@radcore/lib-platform';
import { jobBillTotal, salePrice } from '@radcore/lib-sales';
import { itemLabels, serviceItems } from '@radcore/lib-stock';
import { and, asc, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import type { answerEstimate, getEstimate, markNotWorthRepairing, putEstimate, reviseEstimate, sendEstimate } from '../contract.ts';
import { removeFormFiles, sendFormMoves } from './counter-files.ts';
import { jobFor } from './jobs.ts';
import { moveJob } from './work.ts';

/** The job, locked, if it is in `from` and the person may price estimates (else not_found / wrong_status). */
export async function lockJob(ctx: Ctx, id: string, from: string, staff = true) {
  const [job] = await serviceTx(ctx).select().from(jobs).where(eq(jobs.id, id)).for('update');
  if (job === undefined || (staff && !ctx.can('estimates:write'))) throw new AppError('not_found', 'There is no such job');
  if (job.status !== from) throw new AppError('wrong_status', `This job is ${job.status.replaceAll('_', ' ')}: this applies only in ${from}`);
  return job;
}

/** The job's latest estimate version, with its lines in order. */
async function latest(ctx: Ctx, jobId: string) {
  const tx = serviceTx(ctx);
  const [estimate] = await tx.select().from(estimates).where(eq(estimates.jobId, jobId)).orderBy(desc(estimates.version)).limit(1);
  const lines = estimate === undefined ? [] : await tx.select().from(estimateLines).where(eq(estimateLines.estimateId, estimate.id)).orderBy(asc(estimateLines.lineNo));
  return { estimate, lines };
}

type Line = Out<typeof getEstimate>['lines'][number];
const total = (lines: readonly Line[]) => roundMoney(sum(lines.map((l) => l.amount)));

type Priced = Pick<typeof estimateLines.$inferSelect, 'itemId' | 'quantity' | 'warranty' | 'rate'>;

/** The lines' GST and total as the bill would have them today, a warranty line at 0. Null with no lines, and where an HSN has
 * no rate today (the page must still open, and the bill itself says what is missing). */
export async function withGst(ctx: Ctx, lines: readonly Priced[], missing?: (why: string) => void) {
  if (lines.length === 0) return null;
  return jobBillTotal(ctx, today(), lines.map((l) => ({ itemId: l.itemId, qty: quantityString().parse(String(l.quantity)),
    rate: unitPriceString().parse(l.warranty ? '0' : l.rate), discountPercent: percentString().parse('0') }))).catch((e: unknown) => {
    if (e instanceof AppError && e.code === 'no_gst_rate') {
      missing?.(e.message);
      return null;
    }
    throw e;
  });
}

/**
 * What the hand-back bill will ask, GST and all: the approved lines, a warranty line at 0, as billJob bills them. Null while
 * the job is not a repaired one at ready with an approved estimate. Shared by the tracking page and the estimate.
 */
export async function amountDue(ctx: Ctx, job: { status: string; outcome: string | null }, estimateStatus: string | undefined,
  lines: readonly Priced[]): Promise<string | null> {
  if (job.status !== 'ready' || job.outcome !== 'repaired' || estimateStatus !== 'approved') return null;
  return (await withGst(ctx, lines))?.total ?? null;
}

/** GET /jobs/:id/estimate. */
export async function jobEstimate(ctx: Ctx, { id, draft }: In<typeof getEstimate>): Promise<Out<typeof getEstimate>> {
  const job = await jobFor(ctx, id);
  const { estimate, lines } = await latest(ctx, id);
  const tx = serviceTx(ctx);
  // With no estimate yet: the parts picked at diagnosis at the customer's list rate (a warranty job's at 0), to start from.
  const picked = estimate === undefined && draft === undefined ? await tx.select().from(jobParts).where(eq(jobParts.jobId, id)) : [];
  const warranty = job.warranty === 'warranty';
  const listRate = async (itemId: string) => (await salePrice(ctx, { itemId, partyId: job.partyId ?? undefined, on: today() })).rate;
  const starter = await Promise.all(picked.map(async (p) => ({
    kind: 'part' as const, itemId: p.itemId, quantity: p.quantity, warranty, rate: warranty ? '0' : await listRate(p.itemId) ?? '0',
  })));
  // The lines being typed, priced as if they were saved: nothing is stored.
  const typed = draft?.map((l) => ({ ...l, quantity: l.count, warranty }));
  const source = typed ?? (estimate === undefined ? starter : lines);
  const labels = await itemLabels(ctx, source.map((l) => l.itemId));
  // Billing a line no price list holds needs an approval, so it is said here (W11). A warranty line costs nothing.
  const unlisted = new Set(warranty ? [] : await Promise.all([...new Set(source.map((l) => l.itemId))].map(async (id) => (await listRate(id) === null ? id : null))));
  const out: Line[] = source.map((l) => ({
    kind: l.kind as Line['kind'], itemId: l.itemId, count: l.quantity, rate: l.rate as Line['rate'], warranty: l.warranty,
    sku: labels.get(l.itemId)?.sku ?? '', name: labels.get(l.itemId)?.name ?? '', amount: lineAmount(String(l.quantity), warranty ? '0' : l.rate),
    noListRate: unlisted.has(l.itemId),
  }));
  // Billing stops on a missing GST rate, so the tab says which (W11).
  let gstNote: string | null = null;
  const gst = await withGst(ctx, source, (why) => { gstNote = why; });
  return {
    warranty: job.warranty === 'warranty',
    version: estimate?.version ?? null, status: estimate === undefined ? null : (estimate.status === 'superseded' ? 'sent' : estimate.status) as Out<typeof getEstimate>['status'],
    lines: out, total: total(out), gst, gstNote, amountDue: await amountDue(ctx, job, estimate?.status, lines), charges: (await serviceItems(ctx)).map((c) => ({ itemId: c.itemId, name: c.name })),
    answer: estimate?.answeredAt == null || estimate.answeredHow === null ? null
      : { at: estimate.answeredAt.toISOString(), how: estimate.answeredHow as 'phone' | 'in_person' | 'link', reason: estimate.declineReason },
  };
}

/** The parts already issued to the job, with how many. */
const fittedParts = (ctx: Ctx, jobId: string) => serviceTx(ctx).select({ itemId: jobParts.itemId, quantity: jobParts.quantity }).from(jobParts)
  .where(and(eq(jobParts.jobId, jobId), isNotNull(jobParts.transferId)));

/** The parts the latest approved version names. */
const approvedParts = async (ctx: Ctx, jobId: string) => {
  const tx = serviceTx(ctx);
  const [approved] = await tx.select({ id: estimates.id }).from(estimates).where(and(eq(estimates.jobId, jobId), eq(estimates.status, 'approved'))).orderBy(desc(estimates.version)).limit(1);
  return new Set(approved === undefined ? [] : (await tx.select({ itemId: estimateLines.itemId }).from(estimateLines)
    .where(and(eq(estimateLines.estimateId, approved.id), eq(estimateLines.kind, 'part')))).map((l) => l.itemId));
};

/** A fitted part on the last approved version stays on the estimate at the quantity fitted, or it is never billed and stays in the bay.
 * One billed before a return isn't on it; and nothing is asked as the job comes back from a return, whose parts are billed. */
async function refuseFittedChange(ctx: Ctx, jobId: string, lines: readonly { kind: string; itemId: string; quantity: unknown }[]): Promise<void> {
  const approved = await approvedParts(ctx, jobId);
  const kept = (await fittedParts(ctx, jobId)).filter((p) => approved.has(p.itemId));
  if (kept.length === 0) return;
  // A revision only goes round between quote and approval, so the move that brought the job to its estimate is the latest from elsewhere.
  const [into] = await serviceTx(ctx).select({ from: jobEvents.fromStatus }).from(jobEvents)
    .where(and(eq(jobEvents.jobId, jobId), eq(jobEvents.toStatus, 'quote'), ne(jobEvents.fromStatus, 'approval'))).orderBy(desc(jobEvents.createdAt), desc(jobEvents.id)).limit(1);
  if (into?.from === 'returned') return;
  const changed = kept.find((p) => !sum(lines.filter((l) => l.kind === 'part' && l.itemId === p.itemId).map((l) => String(l.quantity))).eq(String(p.quantity)));
  if (changed === undefined) return;
  const name = (await itemLabels(ctx, [changed.itemId])).get(changed.itemId)?.name ?? '';
  throw new AppError('fitted_part_changed', `${name} is already fitted: keep it on the estimate, quantity ${String(changed.quantity)}`);
}

/** PUT /jobs/:id/estimate: the open draft's lines rewritten whole (a new version if none is open). */
export async function setEstimate(ctx: Ctx, { id, lines }: In<typeof putEstimate>): Promise<Out<typeof putEstimate>> {
  const job = await lockJob(ctx, id, 'quote');
  const warranty = job.warranty === 'warranty';
  const tx = serviceTx(ctx);
  const partIds = lines.filter((l) => l.kind === 'part').map((l) => l.itemId);
  const known = new Set((partIds.length === 0 ? [] : await tx.select({ itemId: serviceParts.itemId }).from(serviceParts).where(and(inArray(serviceParts.itemId, partIds), eq(serviceParts.active, true)))).map((p) => p.itemId));
  // A part already fitted stays priceable though the catalog has since switched it off.
  for (const p of await fittedParts(ctx, id)) known.add(p.itemId);
  const charges = new Set((await serviceItems(ctx)).map((c) => c.itemId));
  for (const [n, l] of lines.entries()) {
    if (l.kind === 'part' && !known.has(l.itemId)) throw new AppError('not_a_part', 'Pick parts from the catalog', [{ path: ['lines', n, 'itemId'], code: 'not_a_part', message: 'Pick a part from the catalog' }]);
    if (l.kind === 'service' && !charges.has(l.itemId)) throw new AppError('not_a_charge', 'Pick a service from the list', [{ path: ['lines', n, 'itemId'], code: 'not_a_charge', message: 'Pick a service from the list' }]);
  }
  const { estimate } = await latest(ctx, id);
  let draft = estimate?.status === 'draft' ? estimate : undefined;
  if (draft === undefined) {
    [draft] = await tx.insert(estimates).values({ jobId: id, version: (estimate?.version ?? 0) + 1, status: 'draft' }).returning();
  }
  if (draft === undefined) throw new Error('the estimate was not stored');
  await tx.delete(estimateLines).where(eq(estimateLines.estimateId, draft.id));
  if (lines.length > 0) {
    await tx.insert(estimateLines).values(lines.map((l, n) => ({ estimateId: draft.id, lineNo: n + 1, kind: l.kind, itemId: l.itemId, quantity: l.count, rate: warranty ? '0' : l.rate, warranty })));
  }
  return {};
}

/** POST /jobs/:id/estimate/send. */
export async function sendEstimateNow(ctx: Ctx, { id }: In<typeof sendEstimate>): Promise<Out<typeof sendEstimate>> {
  await lockJob(ctx, id, 'quote');
  const { estimate, lines } = await latest(ctx, id);
  if (estimate?.status !== 'draft' || lines.length === 0) throw new AppError('empty_estimate', 'Price at least one line before sending');
  await refuseFittedChange(ctx, id, lines);
  const shown = lines.map((l) => [l.kind, l.itemId, l.quantity, l.rate, l.warranty]);
  // Nothing to pay is only right under warranty (W5).
  if (lines.every((l) => !l.warranty && dec(l.rate).isZero())) throw new AppError('empty_estimate', 'The estimate comes to nothing: give its lines a rate');
  await serviceTx(ctx).update(estimates).set({ status: 'sent', hash: createHash('sha256').update(JSON.stringify(shown)).digest('hex'), sentAt: new Date() })
    .where(and(eq(estimates.id, estimate.id), eq(estimates.status, 'draft')));
  await moveJob(ctx, id, 'quote', { status: 'approval' }, null);
  return {};
}

/** POST /jobs/:id/estimate/revise. */
export async function reviseEstimateNow(ctx: Ctx, { id }: In<typeof reviseEstimate>): Promise<Out<typeof reviseEstimate>> {
  await lockJob(ctx, id, 'approval');
  const tx = serviceTx(ctx);
  const { estimate, lines } = await latest(ctx, id);
  if (estimate?.status !== 'sent') throw new AppError('wrong_status', 'There is no sent estimate to revise');
  await dropSignature(ctx, estimate);
  await tx.update(estimates).set({ status: 'superseded' }).where(eq(estimates.id, estimate.id));
  const [draft] = await tx.insert(estimates).values({ jobId: id, version: estimate.version + 1, status: 'draft' }).returning();
  if (draft === undefined) throw new Error('the estimate was not stored');
  await tx.insert(estimateLines).values(lines.map((l) => ({ estimateId: draft.id, lineNo: l.lineNo, kind: l.kind, itemId: l.itemId,
    quantity: l.quantity, rate: l.rate, warranty: l.warranty })));
  await moveJob(ctx, id, 'approval', { status: 'quote' }, null);
  return {};
}

/** POST /jobs/:id/estimate/answer. */
export async function answerEstimateNow(ctx: Ctx, { id, version, how, answer }: In<typeof answerEstimate>): Promise<Out<typeof answerEstimate>> {
  await lockJob(ctx, id, 'approval');
  await recordAnswer(ctx, id, version, how, answer);
  return {};
}

/** The job's sent estimate, if it is still the version the answer is for. */
export async function sentVersion(ctx: Ctx, jobId: string, version: number) {
  const { estimate } = await latest(ctx, jobId);
  if (estimate?.status !== 'sent') throw new AppError('wrong_status', 'There is no sent estimate to answer');
  if (estimate.version !== version) throw new AppError('version_changed', 'The estimate was revised: answer the new version');
  return estimate;
}

/** The staged signature moved to its record key, once the file check has passed it. */
async function keepSignature(ctx: Ctx, fileId: string | null): Promise<void> {
  if (fileId === null) throw new AppError('signature_missing', 'Draw your signature and add it before approving');
  await readyFile(ctx, 'job_signature', fileId);
  await sendFormMoves(ctx, await rekeyFiles(ctx, [fileId]));
}

/** A signature drawn and not used (drawn again, declined, or the estimate revised): its row and its staged upload go. */
export async function dropSignature(ctx: Ctx, { id, signatureFileId }: { id: string; signatureFileId: string | null }): Promise<void> {
  if (signatureFileId === null) return;
  await serviceTx(ctx).update(estimates).set({ signatureFileId: null }).where(eq(estimates.id, id));
  await removeFormFiles(ctx, { fileIds: [signatureFileId], moves: (await storeKeys(ctx, [signatureFileId])).map((from) => ({ from, to: null })) });
}

/** The sent version's answer, the job (locked, in `approval`) moved on: approved → `repair`, declined → `ready`, not repaired. Also the customer's own, by link. */
export async function recordAnswer(ctx: Ctx, id: string, version: number, how: 'phone' | 'in_person' | 'link',
  answer: In<typeof answerEstimate>['answer'], name: string | null = null): Promise<void> {
  const estimate = await sentVersion(ctx, id, version);
  // Approving by the link keeps the drawn signature; any other answer drops one drawn and not used (ADR-011 §7).
  if (how === 'link' && answer.result === 'approved') await keepSignature(ctx, estimate.signatureFileId);
  else await dropSignature(ctx, estimate);
  const approved = answer.result === 'approved';
  await serviceTx(ctx).update(estimates).set({ status: approved ? 'approved' : 'declined', answeredAt: new Date(), answeredHow: how, declineReason: answer.result === 'declined' ? answer.reason : null, answeredName: name })
    .where(eq(estimates.id, estimate.id));
  // Only the newest approval counts: the dashboard adds up every approved version.
  if (approved) await serviceTx(ctx).update(estimates).set({ status: 'superseded' }).where(and(eq(estimates.jobId, id), eq(estimates.status, 'approved'), ne(estimates.id, estimate.id)));
  // Approved with a part still on order, the job waits in `parts` rather than going to repair (ADR-011 §2).
  const [waiting] = await serviceTx(ctx).select({ id: partWaits.id }).from(partWaits).where(and(eq(partWaits.jobId, id), eq(partWaits.status, 'on_order'))).limit(1);
  await (answer.result === 'approved' ? moveJob(ctx, id, 'approval', { status: waiting === undefined ? 'repair' : 'parts' }, null)
    : moveJob(ctx, id, 'approval', { status: 'ready', outcome: 'not_repaired' }, answer.reason));
}

/** POST /jobs/:id/not-worth-repairing. */
export async function notWorthRepairing(ctx: Ctx, { id, reason }: In<typeof markNotWorthRepairing>): Promise<Out<typeof markNotWorthRepairing>> {
  await lockJob(ctx, id, 'quote');
  await moveJob(ctx, id, 'quote', { status: 'ready', outcome: 'not_repaired' }, reason);
  return {};
}
