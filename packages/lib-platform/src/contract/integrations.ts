// The integration status routes (ADR-013 §4, §7, §11; RAD-196), re-exported by ../contract.ts. Each source an outside
// service reaches us by: whether its secret is set (never its value), its last delivery, and how many are stuck, refused
// or held. Deliveries are listed without their payload, which may be personal. A stuck one is sent again under its own key.
import { idString, listInput, listOf, momentString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const source = () => z.string().min(1).max(200);

/** GET /integrations/sources (integrations:read): every source, and how its deliveries stand. `secretSet` is null where the
 * source has no stored secret (the website form), and `lastRefusal` is why its latest refused delivery was refused.
 * `lastDeliveryAt` is the last real one; `lastTestAt` the last a provider sent as a test (Google's "send test data"). */
export const listIntegrationSources = sessionContract('GET', '/integrations/sources', 'integrations:read', {
  input: z.object({}),
  output: z.object({ sources: z.array(z.object({
    source: source(), secretSet: z.boolean().nullable(), lastDeliveryAt: momentString().nullable(), lastTestAt: momentString().nullable(),
    // The last connection check (RAD-200): when, whether it worked, why not, and when the token ends where the provider says.
    check: z.object({ checkedAt: momentString(), ok: z.boolean(), errorCode: z.string().nullable(), expiresAt: momentString().nullable() }).nullable(),
    stuck: z.number().int().min(0), refused: z.number().int().min(0), held: z.number().int().min(0),
    lastRefusal: z.string().nullable(),
  })) }),
});

/** GET /integrations/deliveries (integrations:read): deliveries newest first, one source or all, and only those stuck
 * (unprocessed for over 30 minutes), refused or held when asked. No payload. */
export const listIntegrationDeliveries = sessionContract('GET', '/integrations/deliveries', 'integrations:read', {
  input: listInput(z.object({ source: source().optional(), status: z.enum(['stuck', 'refused', 'held']).optional() })),
  output: listOf(z.object({
    id: idString(), source: source(), receivedAt: momentString(), processedAt: momentString().nullable(),
    outcome: z.enum(['done', 'held', 'stale', 'refused']).nullable(), note: z.string().nullable(),
  })),
});

/** POST /integrations/deliveries/:id/retry (integrations:retry): sends an unprocessed delivery's job again. It never
 * edits the payload, and the job is safe to repeat. A processed one, or a refused one, isn't sent again. */
export const retryIntegrationDelivery = sessionContract('POST', '/integrations/deliveries/:id/retry', 'integrations:retry', {
  input: z.object({ id: idString() }),
  output: z.object({}),
  errors: ['not_retryable'],
});
