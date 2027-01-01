// The pipeline (M3-05, RAD-109): working a lead from New to Converted or Lost, with the CRM's own lists (lead-lists.ts):
// a lost reason, a follow-up plan, a quick reply, each an active item named by id.
// - Every write locks the lead's row first, so two people working one lead take turns.
// - Who sees whose leads is the key's scope (E7), and with leads:unassigned the unowned ones too (D-11), in each reading
//   function itself so E7 sees it. Acting on an unowned lead takes it; only `all` scope hands one on (the architect on
//   RAD-109).
// - A follow-up that falls due tells its owner once a day's run finds it (crm.follow_up_due), never the whole number.
import {
  after, crmTx, followUpPlanSteps, followUpPlans, leadActivities, leadLostReasons, leads, quickReplies, searchWords,
} from '@radcore/db/crm';
import { addDays, type In, indiaTimeToMoment, maskOf, normaliseEmail, type Out } from '@radcore/lib-common';
import {
  AppError, type Ctx, cursorOf, found, holdsKey, isoMoment, type JobContract, listScope, MOMENT_PAGE_KEY, notify, pageRows, peopleHolding,
  principalId, principalsOf, refuseIfOptedOut, roleOf, today, refuseStale,
} from '@radcore/lib-platform';
import { and, asc, count, desc, eq, gte, isNotNull, isNull, lte, ne, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type {
  assignLead, followUpLead, getHeldLeads, getLeadCounts, handOverLeads, LEAD_STAGES, listLeadHolders, listLeads, moveLead, planLead, quickReply, updateLead,
} from '../contract.ts';
import { leadNotice, noteOwner } from './leads.ts';
import { fillReply } from './reply-rules.ts';

type Stage = (typeof LEAD_STAGES)[number];

const ENDED: readonly Stage[] = ['converted', 'lost'];

/** GET /leads (leads:read): latest enquiry first, a page at a time, only the principal's own at `own` scope. */
export async function listLeadsPage(ctx: Ctx, input: In<typeof listLeads>): Promise<Out<typeof listLeads>> {
  const key = cursorOf(MOMENT_PAGE_KEY, input.after);
  const f = input.filter;
  const me = ctx.principal.kind === 'user' ? principalId(ctx.principal) : '';
  const rows = await crmTx(ctx).select({ id: leads.id, name: leads.name, phone: leads.phone, stage: leads.stage, owner: leads.owner,
    followUpOn: leads.followUpOn, value: leads.value, score: leads.score, lastEnquiryAt: leads.lastEnquiryAt }).from(leads).where(and(
    f.stage === undefined ? undefined : eq(leads.stage, f.stage),
    f.owner === undefined ? undefined : f.owner === 'none' ? isNull(leads.owner) : eq(leads.owner, f.owner === 'me' ? me : `user:${f.owner}`),
    f.followUpBy === undefined ? undefined : lte(leads.followUpOn, f.followUpBy),
    unownedToo(ctx, listScope(ctx, 'leads:read', leads.owner)),
    after([leads.lastEnquiryAt, leads.id], key && [key.at, key.id], 'desc'),
  )).orderBy(desc(leads.lastEnquiryAt), desc(leads.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (l) => ({ at: l.lastEnquiryAt, id: l.id }));
  // Each owner as a person, by name, as the activities' `by` is (RAD-109); the rows are already within leads:read's scope.
  const who = await principalsOf(ctx, page.flatMap((r) => (r.owner === null ? [] : [r.owner])));
  return {
    // The column is read as PostgreSQL's text, kept so for the page key's microseconds; the answer is an ISO moment.
    items: page.map((r) => ({ ...r, owner: r.owner === null ? null : who(r.owner), phone: maskOf(r.phone, 'last4'), stage: r.stage as Stage,
      lastEnquiryAt: isoMoment(r.lastEnquiryAt) })),
    next,
  };
}

/** GET /leads/counts (D-044): leads first made since midnight in India, in the list's scope. A repeat enquiry is not a new lead. */
export async function leadCounts(ctx: Ctx): Promise<Out<typeof getLeadCounts>> {
  const [row] = await crmTx(ctx).select({ n: count() }).from(leads).where(and(
    gte(leads.createdAt, new Date(indiaTimeToMoment(`${today()}T00:00`))), unownedToo(ctx, listScope(ctx, 'leads:read', leads.owner))));
  return { newToday: row?.n ?? 0 };
}

/** Search across the app (RAD-261): leads by name only, never a phone or email, within the scope of the leads list. */
export async function findLeads(ctx: Ctx, text: string, limit: number): Promise<{ id: string; title: string; detail: string }[]> {
  const words = searchWords([leads.name], text);
  if (words === undefined || !ctx.can('leads:read')) return [];
  const rows = await crmTx(ctx).select({ id: leads.id, title: leads.name, detail: leads.stage }).from(leads)
    .where(and(words, unownedToo(ctx, listScope(ctx, 'leads:read', leads.owner)))).orderBy(desc(leads.lastEnquiryAt), desc(leads.id)).limit(limit);
  return rows.flatMap((r) => (r.title === null ? [] : [{ ...r, title: r.title }]));
}

/** A list's scope, widened to the unowned leads for a holder of leads:unassigned; every lead (undefined) stays so. */
const unownedToo = (ctx: Ctx, scope: SQL | undefined) =>
  scope === undefined || !ctx.can('leads:unassigned') ? scope : or(scope, isNull(leads.owner));

/**
 * The lead, locked for a write, when the principal may change it; not_found otherwise, as if there were none. An
 * unowned one is taken first by someone who works only their own (D-11): `lead_taken` if another got there first.
 */
async function leadFor(ctx: Ctx, id: string) {
  const tx = crmTx(ctx);
  const seen = await found(tx.select({ owner: leads.owner }).from(leads).where(eq(leads.id, id)), 'There is no such lead');
  // `readAt` is the row's last write before this request's own: taking an unowned lead writes it.
  let readAt: Date | undefined;
  if (seen.owner === null && !ctx.can('leads:write', { owner: '' })) {
    if (ctx.principal.kind !== 'user' || !ctx.can('leads:unassigned')) throw new AppError('not_found', 'There is no such lead');
    const [free] = await tx.select({ updatedAt: leads.updatedAt }).from(leads).where(and(eq(leads.id, id), isNull(leads.owner))).for('update');
    if (free === undefined) throw new AppError('lead_taken', 'Someone else has just taken this lead');
    readAt = free.updatedAt;
    await tx.update(leads).set({ owner: principalId(ctx.principal), followUpToldOn: null }).where(eq(leads.id, id));
    await noteOwner(ctx, id, principalId(ctx.principal));
  }
  const lead = await found(tx.select({ name: leads.name, phone: leads.phone, email: leads.email, partyId: leads.partyId, owner: leads.owner, stage: leads.stage, followUpOn: leads.followUpOn,
    planId: leads.planId, planStep: leads.planStep, updatedAt: leads.updatedAt }).from(leads).where(eq(leads.id, id)).for('update'), 'There is no such lead');
  ctx.see('leads:write', { owner: lead.owner ?? '' });
  return { ...lead, updatedAt: readAt ?? lead.updatedAt };
}

/** A lead about to be quoted (RAD-229; lib-sales calls these two, no route): locked, and one the person may change, so
 * two converting it at once take turns. */
export const holdLeadToQuote = (ctx: Ctx, id: string) => leadFor(ctx, id);

/** The party the held lead is now known as. */
export async function linkLeadParty(ctx: Ctx, id: string, partyId: string): Promise<void> {
  await crmTx(ctx).update(leads).set({ partyId }).where(eq(leads.id, id));
}

/** A follow-up is set for today or later; a day already kept may stay as it is (D-077). */
function notPast(field: 'followUpOn' | 'nextOn', day: string | null | undefined, kept?: string | null): void {
  if (day !== null && day !== undefined && day !== kept && day < today()) {
    const message = 'Choose today or a later day';
    throw new AppError('past_follow_up', message, [{ path: [field], code: 'past_follow_up', message }]);
  }
}

const wrongStage = () => new AppError('wrong_stage', 'Move the lead back into the pipeline first');

/** PATCH /leads/:id (leads:write). */
export async function updateLeadDetails(ctx: Ctx, { id, version, email, ...rest }: In<typeof updateLead>): Promise<Out<typeof updateLead>> {
  const lead = await leadFor(ctx, id);
  refuseStale(version, lead.updatedAt);
  notPast('followUpOn', rest.followUpOn, lead.followUpOn);
  const set = Object.fromEntries(Object.entries({ ...rest, email: email === null || email === undefined ? email : normaliseEmail(email) })
    .filter(([, v]) => v !== undefined));
  if (Object.keys(set).length > 0) await crmTx(ctx).update(leads).set(set).where(eq(leads.id, id));
  return {};
}

/** POST /leads/:id/stage (leads:write). */
export async function moveLeadStage(ctx: Ctx, { id, stage, lostReasonId, note }: In<typeof moveLead>): Promise<Out<typeof moveLead>> {
  const lead = await leadFor(ctx, id);
  const tx = crmTx(ctx);
  const [reason] = stage !== 'lost' || lostReasonId === undefined ? [] : await tx.select({ id: leadLostReasons.id, label: leadLostReasons.label })
    .from(leadLostReasons).where(and(eq(leadLostReasons.id, lostReasonId), eq(leadLostReasons.active, true)));
  if (stage === 'lost' && reason === undefined) {
    throw new AppError('unknown_reason', 'Choose why the lead was lost', [{ path: ['lostReasonId'], code: 'unknown', message: 'Choose a reason' }]);
  }
  // A lead back in the pipeline is due today unless it has a day already, so it doesn't sit there unseen (D-078).
  const ends = ENDED.includes(stage) ? { followUpOn: null, planId: null, planStep: null }
    : ENDED.includes(lead.stage as Stage) && lead.followUpOn === null ? { followUpOn: today(), followUpToldOn: null } : {};
  await tx.update(leads).set({ stage, lostReasonId: reason?.id ?? null, ...ends }).where(eq(leads.id, id));
  await tx.insert(leadActivities).values({ leadId: id, kind: 'stage', stage, note: note ?? null, subject: reason?.label ?? null });
  return {};
}

/** POST /leads/:id/follow-up (leads:write). With no `nextOn`, a plan's next step is taken; its last ends the plan. */
export async function followUpDone(ctx: Ctx, { id, note, nextOn }: In<typeof followUpLead>): Promise<Out<typeof followUpLead>> {
  const lead = await leadFor(ctx, id);
  // A converted lead with a follow-up is one still being quoted (D-012).
  if (lead.stage === 'lost' || (lead.stage === 'converted' && lead.followUpOn === null)) throw wrongStage();
  notPast('nextOn', nextOn);
  const tx = crmTx(ctx);
  // This step and the one after it, as the plan reads now: a step it no longer has ends the plan.
  const steps = nextOn !== undefined || lead.planId === null || lead.planStep === null ? undefined
    : await tx.select({ step: followUpPlanSteps.step, afterDays: followUpPlanSteps.afterDays }).from(followUpPlanSteps)
      .where(and(eq(followUpPlanSteps.planId, lead.planId), gte(followUpPlanSteps.step, lead.planStep)))
      .orderBy(asc(followUpPlanSteps.step)).limit(2);
  const [now, then] = steps?.[0]?.step === lead.planStep ? steps ?? [] : [];
  const followUpOn = nextOn ?? (now === undefined ? null : addDays(today(), now.afterDays));
  const plan = steps === undefined ? {} : then === undefined ? { planId: null, planStep: null } : { planStep: then.step };
  await tx.update(leads).set({ followUpOn, ...plan, ...(lead.stage === 'new' ? { stage: 'contacted' } : {}) }).where(eq(leads.id, id));
  await tx.insert(leadActivities).values({ leadId: id, kind: 'follow_up', note: note ?? null });
  return { followUpOn };
}

/** POST /leads/:id/plan (leads:write). Its first step sets the follow-up; planStep is the one the next follow-up takes. */
export async function putOnPlan(ctx: Ctx, { id, planId }: In<typeof planLead>): Promise<Out<typeof planLead>> {
  const lead = await leadFor(ctx, id);
  const tx = crmTx(ctx);
  if (planId === null) {
    await tx.update(leads).set({ planId: null, planStep: null }).where(eq(leads.id, id));
    return { followUpOn: lead.followUpOn };
  }
  const [first, second] = await tx.select({ step: followUpPlanSteps.step, afterDays: followUpPlanSteps.afterDays }).from(followUpPlanSteps)
    .innerJoin(followUpPlans, eq(followUpPlans.id, followUpPlanSteps.planId))
    .where(and(eq(followUpPlans.id, planId), eq(followUpPlans.active, true))).orderBy(asc(followUpPlanSteps.step)).limit(2);
  if (first === undefined) throw new AppError('unknown_plan', 'There is no such plan', [{ path: ['planId'], code: 'unknown', message: 'Choose a plan' }]);
  if (ENDED.includes(lead.stage as Stage)) throw wrongStage();
  const followUpOn = addDays(today(), first.afterDays);
  await tx.update(leads).set({ followUpOn, ...(second === undefined ? { planId: null, planStep: null } : { planId, planStep: second.step }) })
    .where(eq(leads.id, id));
  return { followUpOn };
}

/** POST /leads/:id/quick-reply (leads:write). The screen opens WhatsApp with it; nothing is sent from here. Its
 * placeholders are filled for the lead (M3-06, reply-rules.ts). */
export async function quickReplyText(ctx: Ctx, { id, replyId }: In<typeof quickReply>): Promise<Out<typeof quickReply>> {
  const lead = await leadFor(ctx, id);
  await refuseIfOptedOut(ctx, lead.phone);
  const tx = crmTx(ctx);
  const [reply] = await tx.select({ title: quickReplies.title, body: quickReplies.body }).from(quickReplies)
    .where(and(eq(quickReplies.id, replyId), eq(quickReplies.active, true)));
  if (reply === undefined) throw new AppError('unknown_reply', 'There is no such quick reply', [{ path: ['replyId'], code: 'unknown', message: 'Choose a reply' }]);
  if (lead.stage === 'new') await tx.update(leads).set({ stage: 'contacted' }).where(eq(leads.id, id));
  await tx.insert(leadActivities).values({ leadId: id, kind: 'quick_reply', note: reply.title });
  const owner = lead.owner === null ? null : (await principalsOf(ctx, [lead.owner]))(lead.owner).displayName;
  return { text: fillReply(reply.body, { name: lead.name, owner }) };
}

/** GET /leads/holders (leads:write at `all`): the people a lead may be handed to, as assignLeadOwner accepts them. */
export async function leadHolders(ctx: Ctx): Promise<Out<typeof listLeadHolders>> {
  if (!ctx.can('leads:write', { owner: '' })) throw new AppError('forbidden', 'Only someone who works every lead may hand one on');
  return { items: await peopleHolding(ctx, 'leads:read') };
}

const openLeadsOf = (owner: string) => and(eq(leads.owner, `user:${owner}`), ne(leads.stage, 'converted'), ne(leads.stage, 'lost'));

/** GET /leads/held/:owner (leads:write at `all`): the open leads a person owns, whatever their role is today. */
export async function heldLeads(ctx: Ctx, { owner }: In<typeof getHeldLeads>): Promise<Out<typeof getHeldLeads>> {
  if (!ctx.can('leads:write', { owner: '' })) throw new AppError('forbidden', 'Only someone who works every lead may hand one on');
  const [row] = await crmTx(ctx).select({ n: count() }).from(leads).where(openLeadsOf(owner));
  return { open: row?.n ?? 0 };
}

/** POST /leads/held/:owner (leads:write at `all`): all of them to one person, or back to no one. */
export async function handOver(ctx: Ctx, { owner, to }: In<typeof handOverLeads>): Promise<Out<typeof handOverLeads>> {
  if (!ctx.can('leads:write', { owner: '' })) throw new AppError('forbidden', 'Only someone who works every lead may hand one on');
  if (to === owner) return {};
  if (to !== null) await mayOwn(ctx, to, 'to');
  const next = to === null ? null : `user:${to}`;
  const moved = await crmTx(ctx).update(leads).set({ owner: next, followUpToldOn: null }).where(openLeadsOf(owner)).returning({ id: leads.id });
  await noteOwner(ctx, moved.map((l) => l.id), next);
  return {};
}

/** Refuses a new owner who doesn't exist or can't see leads. */
async function mayOwn(ctx: Ctx, owner: string, field = 'owner'): Promise<void> {
  if (await roleOf(ctx, `user:${owner}`) === undefined) {
    throw new AppError('unknown_person', 'There is no such person', [{ path: [field], code: 'unknown', message: 'Choose a person' }]);
  }
  // A lead handed to someone who can't see leads would be lost to them and to their bell (the architect on #262).
  if (await holdsKey(ctx, owner, 'leads:read') !== true) {
    throw new AppError('owner_cannot_see_leads', 'That person can’t see leads', [{ path: [field], code: 'owner_cannot_see_leads',
      message: 'Choose someone whose account is active and whose role sees leads' }]);
  }
}

/** POST /leads/:id/owner (leads:write at `all`): hands a lead to an active person whose role sees leads, or back to no
 * one. Its new owner is told of a follow-up already due. */
export async function assignLeadOwner(ctx: Ctx, { id, owner }: In<typeof assignLead>): Promise<Out<typeof assignLead>> {
  if (!ctx.can('leads:write', { owner: '' })) throw new AppError('forbidden', 'Only someone who works every lead may hand one on');
  const tx = crmTx(ctx);
  const was = await found(tx.select({ owner: leads.owner }).from(leads).where(eq(leads.id, id)).for('update'), 'There is no such lead');
  const to = owner === null ? null : `user:${owner}`;
  if (owner !== null) await mayOwn(ctx, owner);
  await tx.update(leads).set({ owner: to, followUpToldOn: null }).where(eq(leads.id, id));
  if (to !== was.owner) await noteOwner(ctx, id, to);
  return {};
}

/** A follow-up due, to the lead's owner, as for a repeat enquiry. */
export const followUpDue = leadNotice('crm.follow_up_due', 'A follow-up is due', (who) => `Follow up ${who}`);

/** Each morning, every owned lead still in the pipeline whose follow-up has come, told once per follow-up date. A
 * follow-up moved to a day already past is told on the next morning's run, so up to a day late. */
export const followUpsDueWatch: JobContract<object | null> = {
  name: 'crm.follow-ups-due',
  principal: { kind: 'system', name: 'follow-ups-due', permissions: ['leads:read'] },
  input: z.strictObject({}).nullable(),
  // Daily at 02:30 UTC, 08:00 in India.
  every: '30 2 * * *',
  oneAtATime: true,
};

export async function tellFollowUpsDue(ctx: Ctx): Promise<void> {
  const tx = crmTx(ctx);
  const due = await tx.select({ id: leads.id, owner: leads.owner, on: leads.followUpOn }).from(leads).where(and(
    isNotNull(leads.owner), lte(leads.followUpOn, today()), ne(leads.stage, 'lost'),
    or(isNull(leads.followUpToldOn), ne(leads.followUpToldOn, leads.followUpOn)),
    listScope(ctx, 'leads:read', leads.owner)));
  for (const d of due) {
    if (d.owner === null || d.on === null) continue;
    // Only if the date is still the one read: a lead moved meanwhile is told when its new date comes.
    const [told] = await tx.update(leads).set({ followUpToldOn: d.on }).where(and(eq(leads.id, d.id), eq(leads.followUpOn, d.on),
      eq(leads.owner, d.owner))).returning({ id: leads.id });
    if (told !== undefined) await notify(ctx, followUpDue, { to: d.owner.slice('user:'.length), recordId: d.id });
  }
}
