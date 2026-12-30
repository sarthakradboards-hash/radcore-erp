// Webhook intake (ADR-001 §8a, RAD-45, RC-084): a delivery from an outside service is checked on its raw bytes,
// stored once, and answered at once; the work runs later, from the queue, with retries.
//   route ─► the provider's signature check on the raw body (refused: 401, nothing stored)
//   ─► one transaction: insert the delivery under unique (source, delivery id), a repeat stops here (answered 200,
//      nothing queued) ─► queue its job through the outbox ─► commit ─► 200
//   ─► the worker runs the owning library's service as the job's system principal, then marks the delivery processed
// lib-platform knows no provider: the route hands it the provider's check from lib-integrations (ADR-001 §8a).
import { createHash } from 'node:crypto';
import { platformTx, webhookDeliveries } from '@radcore/db/platform';
import type { Contract } from '@radcore/lib-common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Ctx } from './ctx.ts';
import { defineJob, type JobContract, type JobDefinition, type JobMeta } from './jobs.ts';

/** A provider's check of one delivery: refused, or valid with the provider's delivery id (null when it sends none). */
export type WebhookCheck = { valid: false } | { valid: true; deliveryId: string | null };
/** The provider's signature check over the raw bytes, with the request's headers (lib-integrations supplies it), and
 * the hook's stored secret, read by the lane for each request (null when none is stored, which should refuse). */
export type WebhookVerifier = (raw: Buffer, header: (name: string) => string | undefined, secret: string | null) => WebhookCheck;
/** A provider's GET subscription handshake (Meta, WhatsApp): its answer when the stored token matches, else null.
 * `asks` says whether the query is a handshake at all, so one that isn't is refused before the token is read. */
export type WebhookHandshake = { secret: string; asks: (query: (name: string) => string | undefined) => boolean;
  answer: (query: (name: string) => string | undefined, token: string | null) => string | null };
/** Whether a delivery could pass at all, judged without its secret (a signature header of the right shape, say), so a
 * request that couldn't costs no secret read and no KMS decrypt (auditor-2 on #274). */
export type WebhookPrecheck = (raw: Buffer, header: (name: string) => string | undefined) => boolean;

/** The input every webhook job takes: the stored delivery's id only, so its payload has one copy (auditor-2). */
export const webhookDelivery = z.strictObject({ id: z.uuid() });

/** What the owning library's service gets: the stored delivery, loaded by the job in its own transaction. */
export type WebhookDelivery = { id: string; source: string; deliveryId: string; payload: string };

export type Webhook = Readonly<{ contract: Contract; source: string; verify: WebhookVerifier; job: JobContract<{ id: string }>;
  /** The stored secret (`secrets.name`) the verifier checks with, read for each request so a rotated one applies at once. */
  secret?: string; precheck?: WebhookPrecheck; handshake?: WebhookHandshake }>;

/** A webhook route: its contract (a POST with `auth: 'webhook'`), the provider's check, and the job that acts on it. */
export function defineWebhook(contract: Contract, verify: WebhookVerifier, job: JobContract<{ id: string }>,
  stored: { secret?: string; precheck?: WebhookPrecheck; handshake?: WebhookHandshake } = {}): Webhook {
  const source = `${contract.method} ${contract.path}`;
  if (contract.auth !== 'webhook' || contract.method !== 'POST') throw new TypeError(`${source}: a webhook is a POST with auth: 'webhook'`);
  // ADR-001 §6a: a webhook's work runs as a named system principal with only its listed permissions.
  if (job.principal.kind !== 'system') throw new TypeError(`${job.name}: a webhook's job runs as a system principal`);
  const hook = Object.freeze({ contract, source, verify, job, ...stored });
  defined.set(source, hook);
  return hook;
}

/** Every webhook defined in this process, by source: the integration status routes read it (RAD-196). */
export const defined = new Map<string, Webhook>();

/** Stores a checked delivery once and queues its job; false for a repeat: the same provider id, or the same signed body
 * under another id, since many providers put the id in an unsigned header (auditor-2, RC-084). */
export async function takeDelivery(ctx: Ctx, hook: Pick<Webhook, 'source' | 'job'>, raw: Buffer, providerId: string | null): Promise<boolean> {
  const payload = raw.toString('utf8');
  const bodySha256 = createHash('sha256').update(raw).digest('hex');
  const deliveryId = providerId ?? bodySha256;
  const [row] = await platformTx(ctx).insert(webhookDeliveries).values({ source: hook.source, deliveryId, bodySha256, payload })
    .onConflictDoNothing().returning({ id: webhookDeliveries.id });
  if (row === undefined) return false;
  await ctx.jobs.send(hook.job, { id: row.id });
  return true;
}

/** How a service says a delivery wasn't simply done (ADR-013 §4): done with a note (a test lead), taken but held for a person, skipped as older than what
 * is stored, or refused as not something we can take. `note` says why, and is shown on the status screen. */
export type DeliveryOutcome = { outcome: 'done' | 'held' | 'stale' | 'refused'; note: string };

/** Why a payload can't be taken: a plain sentence, then the field paths for whoever repairs it (no logger reaches a job).
 * Never the body's own text, which may be personal. */
const UNREAD = 'What the provider sent couldn’t be read.';
const refusalOf = (e: unknown): string | null => e instanceof z.ZodError
  ? `${UNREAD} (${e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')})`.slice(0, 500)
  : e instanceof SyntaxError ? UNREAD : null;

/** A stored delivery by its id, for a person's release of what its job held (ADR-013 §5); null when none is stored. */
export async function webhookDeliveryById(ctx: Ctx, id: string): Promise<WebhookDelivery | null> {
  const [row] = await platformTx(ctx).select({ id: webhookDeliveries.id, source: webhookDeliveries.source, deliveryId: webhookDeliveries.deliveryId,
    payload: webhookDeliveries.payload }).from(webhookDeliveries).where(eq(webhookDeliveries.id, id));
  return row ?? null;
}

/** A webhook's job: loads its delivery, runs the owning library's service, marks it processed with its outcome, in one
 * transaction, under a lock on the delivery; one already processed is skipped. A payload that fails to parse is `refused`, once, never retried; any other error rolls back and retries. */
export function defineWebhookJob(contract: JobContract<{ id: string }>,
  service: (ctx: Ctx, delivery: WebhookDelivery, meta: JobMeta) => Promise<void | DeliveryOutcome>): JobDefinition {
  return defineJob(contract, async (ctx, { id }, meta) => {
    const tx = platformTx(ctx);
    const [delivery] = await tx.select({ id: webhookDeliveries.id, source: webhookDeliveries.source,
      deliveryId: webhookDeliveries.deliveryId, payload: webhookDeliveries.payload, processedAt: webhookDeliveries.processedAt }).from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, id)).for('update');
    if (delivery === undefined) throw new Error(`${contract.name}: delivery ${id} isn't stored`);
    // A second run (a retry sent while the first is still going, or after it) waits on the lock, then finds it done.
    if (delivery.processedAt !== null) return;
    // A savepoint, so a refusal discards whatever the service had written before it failed.
    const result: DeliveryOutcome | void = await tx.transaction(() => service(ctx, delivery, meta)).catch((e: unknown): DeliveryOutcome => {
      const note = refusalOf(e);
      if (note === null) throw e;
      return { outcome: 'refused', note };
    });
    await tx.update(webhookDeliveries).set({ processedAt: new Date(), outcome: result?.outcome ?? 'done', note: result?.note ?? null })
      .where(eq(webhookDeliveries.id, id));
  });
}
