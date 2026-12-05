// Meta leads (RAD-200, ADR-013 §6, §7): the webhook says only that a lead exists, so its notice waits in meta_lead_waits
// and a job fetches the lead from the Graph API, makes it an enquiry and marks the wait fetched. No call is made inside a
// transaction: each job is its transaction, then the call, then a second transaction to record the answer.
// - metaFetch: one waiting lead. A read, so a failed call is retried by the job's retries.
// - metaCatchUp (integrations:manage): a form's leads of the last 7 days, skipping any already in and fetching any left unfetched.
// - metaCheck (integrations:manage): whether the page token works and when it ends, kept in integration_checks.
// The page token (crm.meta_page_token) is read per call and travels only in Authorization; nothing here logs it.
import { crmTx, metaLeadWaits } from '@radcore/db/crm';
import { normalisePhone, type In } from '@radcore/lib-common';
import { GRAPH_ORIGIN, GRAPH_VERSION, parseMetaLead, parseMetaLeads, parseMetaToken, type MetaLead } from '@radcore/lib-integrations';
import {
  defineJob, recordCheck, storedSecret, type Ctx, type JobContract, type JobDefinition, type Outbound, type ReadOnce, type Secrets,
} from '@radcore/lib-platform';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { catchUpMetaLeads } from '../contract-meta.ts';
import { captureEnquiry } from './leads.ts';

/** The webhook source Meta's leads arrive on: the status screen's key for it. */
const META_SOURCE = 'POST /hooks/meta-leads';
const PAGE_TOKEN = 'crm.meta_page_token';
/** How far back the catch-up looks, and how many pages of 100 it follows: past either, a lead is fetched by its own notice or not at all. */
const CATCH_UP_DAYS = 7;
const CATCH_UP_PAGES = 10;
const DAY_MS = 86_400_000;

export type MetaDeps = {
  secrets: Secrets;
  /** The outbound client for one call: the page token is its credential, which only `Authorization` may carry. */
  outbound: (credential: { scheme: string; token: string }) => Outbound;
};

/** The dependencies of a worker that makes no Meta call (a test listing the jobs): using them refuses. */
export const NO_META: MetaDeps = { secrets: undefined as never, outbound: () => undefined as never };

const system = { kind: 'system', name: 'meta-leads', permissions: ['leads:read', 'leads:write'] } as const;
const ID = z.string().regex(/^[0-9]{1,30}$/);
const META_FETCH: JobContract<{ leadgenId: string }> = { name: 'crm.meta-fetch', principal: system, input: z.object({ leadgenId: ID }), timeoutSeconds: 60 };
const META_CATCH_UP: JobContract<{ formId: string }> = { name: 'crm.meta-catch-up', principal: system, input: z.object({ formId: ID }), timeoutSeconds: 120 };
const META_CHECK: JobContract<Record<string, never>> = { name: 'crm.meta-check', principal: system, input: z.object({}).strict(), timeoutSeconds: 60 };

/** A lead the webhook announced: kept waiting once however often Meta repeats it, and its fetch queued. */
export async function waitForLead(ctx: Ctx, notice: { leadgenId: string; formId: string | null; pageId: string | null }, deliveryId: string): Promise<void> {
  const tx = crmTx(ctx);
  await tx.insert(metaLeadWaits).values({ ...notice, deliveryId, receivedAt: new Date() }).onConflictDoNothing();
  // Queued whenever the lead is still unfetched, so a repeat notice or a retried delivery revives a fetch that dead-lettered;
  // the job itself fetches a lead once.
  const [waiting] = await tx.select({ id: metaLeadWaits.leadgenId }).from(metaLeadWaits)
    .where(and(eq(metaLeadWaits.leadgenId, notice.leadgenId), isNull(metaLeadWaits.fetchedAt)));
  if (waiting !== undefined) await ctx.jobs.send(META_FETCH, { leadgenId: notice.leadgenId });
}

/** The enquiry a fetched lead makes. A lead with no usable phone can't be one (one lead per number), and is only marked fetched. */
async function capture(ctx: Ctx, lead: MetaLead): Promise<void> {
  if (lead.phone === undefined || normalisePhone(lead.phone) === undefined) return;
  await captureEnquiry(ctx, { phone: lead.phone, name: lead.name, email: lead.email, source: 'meta', receivedAt: lead.createdAt });
}

/** The page token, read in a transaction of the job's own and decrypted after it closes; null when none is set. */
const pageToken = ({ secrets }: MetaDeps, again: (work: (ctx: Ctx) => Promise<void>) => Promise<void>): Promise<string | null> => {
  const read: ReadOnce = async (work) => {
    let out: unknown;
    await again(async (c) => { out = await work(c); });
    return out as never;
  };
  return storedSecret(read, secrets, PAGE_TOKEN);
};

/** Why a call to Meta failed, as the code the status screen shows: no token set, the token refused, another answer, or none. */
class MetaCallFailed extends Error {
  readonly code: 'token_missing' | 'token_rejected' | 'meta_error' | 'unreachable';
  constructor(code: MetaCallFailed['code']) {
    super(`Meta call failed: ${code}`);
    this.code = code;
  }
}

type Again = (work: (ctx: Ctx) => Promise<void>) => Promise<void>;
/** One Graph call, or a throw (no token, a refusal, a failed call): a job retries it and its dead letter alerts. */
async function graph(deps: MetaDeps, again: Again, path: string, post = false): Promise<string> {
  const token = await pageToken(deps, again);
  if (token === null) throw new MetaCallFailed('token_missing');
  // debug_token takes the token it inspects as a form field, never in the URL (RC-213).
  const answer = await deps.outbound({ scheme: 'Bearer', token }).request(`${GRAPH_ORIGIN}/${GRAPH_VERSION}${path}`,
    post ? { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ input_token: token }).toString() } : {})
    .catch(() => { throw new MetaCallFailed('unreachable'); });
  if (answer.status !== 200) throw new MetaCallFailed(answer.status === 401 || answer.status === 403 ? 'token_rejected' : 'meta_error');
  return answer.body.toString('utf8');
}

/** One waiting lead, fetched and made an enquiry, once: the mark and the enquiry commit together. */
export const metaFetchJob = (deps: MetaDeps): JobDefinition => defineJob(META_FETCH,
  async (ctx, { leadgenId }) => ((await crmTx(ctx).select({ id: metaLeadWaits.leadgenId }).from(metaLeadWaits)
    .where(and(eq(metaLeadWaits.leadgenId, leadgenId), isNull(metaLeadWaits.fetchedAt)))).length > 0 ? leadgenId : null),
  { afterCommit: async (leadgenId, again) => {
    if (leadgenId === null) return;
    const lead = parseMetaLead(await graph(deps, again, `/${leadgenId}`));
    await again(async (ctx) => {
      const [marked] = await crmTx(ctx).update(metaLeadWaits).set({ fetchedAt: new Date() })
        .where(and(eq(metaLeadWaits.leadgenId, leadgenId), isNull(metaLeadWaits.fetchedAt))).returning({ id: metaLeadWaits.leadgenId });
      if (marked !== undefined) await capture(ctx, lead);
    });
  } });

/** A form's leads of the last CATCH_UP_DAYS days, followed page by page up to CATCH_UP_PAGES, each made an enquiry unless already in.
 * A lead whose wait is still unfetched (its fetch dead-lettered) is fetched here and marked, so catch-up also recovers it. */
export const metaCatchUpJob = (deps: MetaDeps): JobDefinition => defineJob(META_CATCH_UP, async (_ctx, { formId }) => formId,
  { afterCommit: async (formId, again) => {
    const since = Math.floor((Date.now() - CATCH_UP_DAYS * DAY_MS) / 1000);
    const filter = `&filtering=${encodeURIComponent(JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]))}`;
    let after: string | null = null;
    for (let page = 0; page < CATCH_UP_PAGES; page++) {
      const cursor: string = after === null ? '' : `&after=${encodeURIComponent(after)}`;
      const { leads, after: next } = parseMetaLeads(await graph(deps, again, `/${formId}/leads?limit=100${filter}${cursor}`));
      await again(async (ctx) => {
        for (const lead of leads) {
          if (!ID.safeParse(lead.id).success) continue;
          const at = lead.createdAt ?? new Date();
          const [made] = await crmTx(ctx).insert(metaLeadWaits).values({ leadgenId: lead.id, formId, pageId: null, deliveryId: null, receivedAt: at, fetchedAt: new Date() })
            .onConflictDoUpdate({ target: metaLeadWaits.leadgenId, set: { fetchedAt: new Date() }, setWhere: isNull(metaLeadWaits.fetchedAt) })
            .returning({ id: metaLeadWaits.leadgenId });
          if (made !== undefined) await capture(ctx, lead);
        }
      });
      if (next === null) return;
      after = next;
    }
  } });

/** Whether the page token works and when it ends, kept for the status screen and the daily watch. A failed call is a result, not a retry. */
export const metaCheckJob = (deps: MetaDeps): JobDefinition => defineJob(META_CHECK, async () => undefined,
  { afterCommit: async (_none, again) => {
    let result: Parameters<typeof recordCheck>[2];
    try {
      const token = parseMetaToken(await graph(deps, again, '/debug_token', true));
      result = token.valid ? { ok: true, expiresAt: token.expiresAt } : { ok: false, errorCode: 'token_rejected' };
    } catch (e) {
      if (!(e instanceof MetaCallFailed)) throw e;
      result = { ok: false, errorCode: e.code };
    }
    await again((ctx) => recordCheck(ctx, META_SOURCE, result));
  } });

/** POST /integrations/meta/check: queues the check. */
export async function checkMeta(ctx: Ctx): Promise<Record<string, never>> {
  await ctx.jobs.send(META_CHECK, {});
  return {};
}

/** POST /integrations/meta/catch-up: queues the catch-up for a form. */
export async function catchUpMeta(ctx: Ctx, { formId }: In<typeof catchUpMetaLeads>): Promise<Record<string, never>> {
  await ctx.jobs.send(META_CATCH_UP, { formId });
  return {};
}
