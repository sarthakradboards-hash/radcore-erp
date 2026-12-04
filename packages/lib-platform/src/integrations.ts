// The integration status routes' services (ADR-013 §4, §7; RAD-196, RC-084): what each outside source's deliveries
// look like, and a stuck one sent again. Built from the api's webhooks, which name each source's job and secret. A
// delivery's payload is never read here: it may hold a customer's details.
import { after, integrationSecrets, platformTx, webhookDeliveries } from '@radcore/db/platform';
import type { In, Out } from '@radcore/lib-common';
import { and, count, desc, eq, inArray, isNull, lt, max, type SQL } from 'drizzle-orm';
import { listIntegrationDeliveries, listIntegrationSources, retryIntegrationDelivery } from './contract/integrations.ts';
import type { Ctx } from './ctx.ts';
import { AppError } from './errors.ts';
import { cursorOf, isoMoment, MOMENT_PAGE_KEY, pageRows } from './lists.ts';
import { STUCK_AFTER_MS } from './webhooks-watch.ts';
import type { Webhook } from './webhooks.ts';

const stuck = (): SQL | undefined => and(isNull(webhookDeliveries.processedAt), lt(webhookDeliveries.createdAt, new Date(Date.now() - STUCK_AFTER_MS).toISOString()));
const withOutcome = (outcome: 'refused' | 'held'): SQL | undefined => eq(webhookDeliveries.outcome, outcome);

/** GET /integrations/sources, for the webhooks the api mounts. */
export const sourcesOf = (hooks: readonly Webhook[]) => {
  const byName = new Map(hooks.map((h) => [h.source, h]));
  return async (ctx: Ctx): Promise<Out<typeof listIntegrationSources>> => {
    const tx = platformTx(ctx);
    const countBy = async (where: SQL | undefined) => new Map((await tx.select({ source: webhookDeliveries.source, n: count() })
      .from(webhookDeliveries).where(where).groupBy(webhookDeliveries.source)).map((r) => [r.source, r.n]));
    const last = new Map((await tx.select({ source: webhookDeliveries.source, at: max(webhookDeliveries.createdAt) })
      .from(webhookDeliveries).groupBy(webhookDeliveries.source)).map((r) => [r.source, r.at]));
    const [stuckN, refusedN, heldN] = await Promise.all([countBy(stuck()), countBy(withOutcome('refused')), countBy(withOutcome('held'))]);
    const names = hooks.flatMap((h) => (h.secret === undefined ? [] : [h.secret]));
    const set = new Set(names.length === 0 ? [] : (await tx.select({ name: integrationSecrets.name }).from(integrationSecrets)
      .where(inArray(integrationSecrets.name, names))).map((r) => r.name));
    const reasons = new Map<string, string | null>();
    for (const source of new Set([...byName.keys(), ...last.keys()])) {
      const [row] = await tx.select({ note: webhookDeliveries.note }).from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.source, source), withOutcome('refused'))).orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id)).limit(1);
      reasons.set(source, row?.note ?? null);
    }
    return { sources: [...reasons.keys()].sort().map((source) => {
      const secret = byName.get(source)?.secret;
      const at = last.get(source);
      return { source, secretSet: secret === undefined ? null : set.has(secret), lastDeliveryAt: at == null ? null : isoMoment(at),
        stuck: stuckN.get(source) ?? 0, refused: refusedN.get(source) ?? 0, held: heldN.get(source) ?? 0, lastRefusal: reasons.get(source) ?? null };
    }) };
  };
};

/** GET /integrations/deliveries. */
export async function listDeliveries(ctx: Ctx, input: In<typeof listIntegrationDeliveries>): Promise<Out<typeof listIntegrationDeliveries>> {
    const { source, status } = input.filter;
    const key = cursorOf(MOMENT_PAGE_KEY, input.after);
    const rows = await platformTx(ctx).select({ id: webhookDeliveries.id, source: webhookDeliveries.source, at: webhookDeliveries.createdAt,
      processedAt: webhookDeliveries.processedAt, outcome: webhookDeliveries.outcome, note: webhookDeliveries.note }).from(webhookDeliveries)
      .where(and(source === undefined ? undefined : eq(webhookDeliveries.source, source),
        status === 'stuck' ? stuck() : status === undefined ? undefined : withOutcome(status),
        after([webhookDeliveries.createdAt, webhookDeliveries.id], key && [key.at, key.id], 'desc')))
      .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id)).limit(input.limit + 1);
    const { page, next } = pageRows(rows, input.limit, (last) => ({ at: last.at, id: last.id }));
    return { items: page.map((r) => ({ id: r.id, source: r.source, receivedAt: isoMoment(r.at), processedAt: r.processedAt?.toISOString() ?? null,
      outcome: r.outcome as 'done' | 'held' | 'stale' | 'refused' | null, note: r.note })), next };
}

/** POST /integrations/deliveries/:id/retry, for the webhooks the api mounts. */
export const retryDelivery = (hooks: readonly Webhook[]) => {
  const byName = new Map(hooks.map((h) => [h.source, h]));
  return async (ctx: Ctx, { id }: In<typeof retryIntegrationDelivery>): Promise<Record<string, never>> => {
    const [row] = await platformTx(ctx).select({ source: webhookDeliveries.source, processedAt: webhookDeliveries.processedAt })
      .from(webhookDeliveries).where(eq(webhookDeliveries.id, id)).for('update');
    if (row === undefined) throw new AppError('not_found', 'There is no such delivery');
    if (row.processedAt !== null) throw new AppError('not_retryable', 'This delivery was already dealt with, so it is not sent again');
    const hook = byName.get(row.source);
    if (hook === undefined) throw new AppError('not_retryable', 'Nothing handles this source any more');
    await ctx.jobs.send(hook.job, { id });
    return {};
  };
};
