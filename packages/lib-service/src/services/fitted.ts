// The parts a job has fitted: what billing, the estimate and the parts steps go by (ADR-011 §6).
import { jobEvents, jobParts, serviceTx } from '@radcore/db/service';
import type { Ctx } from '@radcore/lib-platform';
import { and, eq, exists, gte, isNotNull, not } from 'drizzle-orm';

/** The parts fitted and not yet billed: those from before a return went on its bill and left with the device. */
export const fittedOf = (ctx: Ctx, jobId: string) => {
  const tx = serviceTx(ctx);
  return tx.select({ itemId: jobParts.itemId, transferId: jobParts.transferId, quantity: jobParts.quantity }).from(jobParts)
    .where(and(eq(jobParts.jobId, jobId), isNotNull(jobParts.transferId), not(exists(tx.select({ id: jobEvents.id }).from(jobEvents)
      .where(and(eq(jobEvents.jobId, jobParts.jobId), eq(jobEvents.toStatus, 'returned'), gte(jobEvents.createdAt, jobParts.updatedAt)))))));
};
