// lib-crm's route contracts (ADR-001 §6, §7a): declared once, shared by the API and the web app. Like every contract
// file it imports only zod and lib-common (D5), so the browser can load it.
import {
  dateString, emailString, idString, listInput, listOf, momentString, moneyString, phoneString, pii, piiRecord, principalOut, sessionContract,
} from '@radcore/lib-common';
import { z } from 'zod';

export { googleLeadHook, metaLeadHook, submitEnquiry, whatsappHook } from './contract-doors.ts';
export { catchUpMetaLeads, checkMetaConnection } from './contract-meta.ts';
export * from './contract-setup.ts';
import { LEAD_SOURCES } from './contract-setup.ts';

/**
 * An enquiry taken by staff, by hand or at the counter (M3-02). A number that already has a lead joins it: the lead's
 * owner is told and its follow-up comes forward to today (RC-142). `repeat` says which happened. `id` is the lead's,
 * left out when the number's lead is one the person may not open, so capture shows nothing of it.
 * The form and the platforms (M3-03) capture through the same service.
 */
export const captureLead = sessionContract('POST', '/leads', 'leads:write', {
  input: z.object({ phone: phoneString(), name: z.string().trim().min(1).max(120).optional(), email: emailString().optional(),
    source: z.enum(['manual', 'walk_in']),
    // A source leads:setup added for this channel, picked at capture (M3-06); else the channel's own.
    sourceId: idString().optional(),
    /** The model or product they want (D-010). */
    modelWanted: z.string().trim().min(1).max(120).optional() }),
  output: z.object({ id: idString().optional(), repeat: z.boolean() }), errors: ['unknown_source'],
});

/** A lead's place in the pipeline (M3-05). Lost needs a reason; a lost lead can be moved back when they return. */
export const LEAD_STAGES = ['new', 'contacted', 'interested', 'meeting_booked', 'converted', 'lost'] as const;
const stage = z.enum(LEAD_STAGES);
const score = z.number().int().min(0).max(100);
const note = () => z.string().trim().min(1).max(2000);

/**
 * A lead with each of its enquiries, newest first, and its timeline, newest first. Its phone and email are personal
 * data, masked without pii:read or leads:contact, and each record shown unmasked is logged as a look. An enquiry's
 * `message` is what the outsider wrote, apart from staff's `notes` (RC-173): a screen shows it as text, never as markup.
 * `planStep` is the step of `planId` its next follow-up takes.
 */
export const getLead = sessionContract('GET', '/leads/:id', 'leads:read', {
  input: z.object({ id: idString() }),
  output: piiRecord('leads', z.object({
    id: idString(), name: z.string().nullable(), phone: pii(z.string(), 'last4'), email: pii(z.string().nullable()),
    owner: principalOut.nullable(), followUpOn: dateString().nullable(), notes: z.string().nullable(), modelWanted: z.string().nullable(), stage,
    lostReasonId: idString().nullable(), value: moneyString().nullable(), score: score.nullable(), planId: idString().nullable(),
    // The party in Masters it became when it was quoted (RAD-229).
    partyId: idString().nullable(),
    planStep: z.number().int().nullable(),
    // What the edit screen sends back, so a save from an earlier read is refused (D-086).
    version: momentString(),
    // When the customer opted out of WhatsApp (RAD-198), if they have; a quick reply is then refused.
    optedOutAt: momentString().nullable(),
    enquiries: z.array(z.object({ source: z.enum(LEAD_SOURCES), message: z.string().nullable(), receivedAt: momentString() })),
    activities: z.array(z.object({ kind: z.enum(['follow_up', 'quick_reply', 'stage', 'owner']), stage: stage.nullable(),
      note: z.string().nullable(), subject: z.string().nullable(), at: momentString(), by: principalOut })),
  }), { seenWith: 'leads:contact' }),
});

/**
 * Leads, latest enquiry first, a page of at most 200 (RC-041). A person who holds leads:read at `own` gets only their
 * own, and the unowned ones too with leads:unassigned (D-11). The phone is the mask itself, its last 4 kept, for every
 * viewer, pii:read included, so no list row can carry a whole number and a list logs no look (RC-041, the architect on
 * #262). The lead's own page shows the number to a pii:read or leads:contact holder, and logs that look.
 * `owner: 'none'` is the unowned ones, an id that person's (still within the viewer's own scope), `followUpBy` those whose follow-up falls on or before that day.
 */
export const listLeads = sessionContract('GET', '/leads', 'leads:read', {
  input: listInput(z.object({ stage: stage.optional(), owner: z.union([z.enum(['me', 'none']), idString()]).optional(), followUpBy: dateString().optional() })),
  output: listOf(z.object({
    id: idString(), name: z.string().nullable(), phone: z.object({ masked: z.string() }), stage, owner: principalOut.nullable(),
    followUpOn: dateString().nullable(), value: moneyString().nullable(), score: score.nullable(), lastEnquiryAt: momentString(),
  })),
});

/** GET /leads/counts (D-044): the leads first made today, India time, within the same scope as the list. */
export const getLeadCounts = sessionContract('GET', '/leads/counts', 'leads:read', {
  input: z.object({}),
  output: z.object({ newToday: z.number().int().nonnegative() }),
});

const active = z.boolean();
const lostReason = z.object({ label: z.string().trim().min(1).max(80) });
const planStep = z.object({ afterDays: z.number().int().min(1).max(365), note: z.string().trim().min(1).max(200).nullable() });
const plan = z.object({ name: z.string().trim().min(1).max(60), steps: z.array(planStep).min(1).max(20) });
const reply = z.object({ title: z.string().trim().min(1).max(60), body: z.string().trim().min(1).max(1000) });

/** The CRM's lists (RAD-109), switched-off items too, so the screen that keeps them shows them; a picker offers the
 * active ones. Read with leads:read, since a salesperson picks a reason, a plan or a reply. */
export const getLeadLists = sessionContract('GET', '/lead-lists', 'leads:read', {
  input: z.object({}),
  output: z.object({
    lostReasons: z.array(lostReason.extend({ id: idString(), active })),
    plans: z.array(plan.extend({ id: idString(), active, steps: z.array(planStep.extend({ step: z.number().int() })) })),
    quickReplies: z.array(reply.extend({ id: idString(), active })),
    // The sources leads:setup added, switched on, for the capture screens' picker (D-010).
    sources: z.array(z.object({ id: idString(), name: z.string(), channel: z.enum(['manual', 'walk_in']) })),
  }),
});

/** A new lost reason (leads:setup). */
export const createLostReason = sessionContract('POST', '/lead-lists/lost-reasons', 'leads:setup', {
  input: lostReason, output: z.object({ id: idString() }), errors: ['name_taken'],
});
/** A lost reason renamed, or switched off or on: leads lost for it keep it. */
export const updateLostReason = sessionContract('PUT', '/lead-lists/lost-reasons/:id', 'leads:setup', {
  input: lostReason.extend({ id: idString(), active }), output: z.object({}), errors: ['name_taken'],
});
/** A new follow-up plan with its steps (leads:setup). */
export const createPlan = sessionContract('POST', '/lead-lists/plans', 'leads:setup', {
  input: plan, output: z.object({ id: idString() }), errors: ['name_taken'],
});
/** A plan rewritten whole: its steps are replaced, and a lead on it takes its next step as the plan now reads. */
export const updatePlan = sessionContract('PUT', '/lead-lists/plans/:id', 'leads:setup', {
  input: plan.extend({ id: idString(), active }), output: z.object({}), errors: ['name_taken'],
});
/** A new quick reply (leads:setup). */
export const createQuickReply = sessionContract('POST', '/lead-lists/quick-replies', 'leads:setup', {
  input: reply, output: z.object({ id: idString() }), errors: ['name_taken'],
});
/** A quick reply rewritten, or switched off or on. */
export const updateQuickReply = sessionContract('PUT', '/lead-lists/quick-replies/:id', 'leads:setup', {
  input: reply.extend({ id: idString(), active }), output: z.object({}), errors: ['name_taken'],
});

/** A lead's details as staff keep them. A field left out is left as it is; null clears it. */
export const updateLead = sessionContract('PATCH', '/leads/:id', 'leads:write', {
  input: z.object({ id: idString(), version: momentString().optional(), name: z.string().trim().min(1).max(120).nullable().optional(),
    email: emailString().nullable().optional(), value: moneyString().nullable().optional(), score: score.nullable().optional(),
    notes: z.string().trim().min(1).max(2000).nullable().optional(), followUpOn: dateString().nullable().optional(),
    modelWanted: z.string().trim().min(1).max(120).nullable().optional() }),
  output: z.object({}), errors: ['lead_taken', 'past_follow_up', 'version_changed'],
});

/** Moves a lead to a stage. Lost takes an active lost reason (`unknown_reason` otherwise); converted and lost end its
 * follow-ups and plan. */
export const moveLead = sessionContract('POST', '/leads/:id/stage', 'leads:write', {
  input: z.object({ id: idString(), stage, lostReasonId: idString().optional(), note: note().optional() }),
  output: z.object({}), errors: ['unknown_reason', 'lead_taken'],
});

/** A follow-up made: kept on the lead's timeline, and a new lead becomes contacted. The next one is `nextOn`, else
 * the plan's next step counted from today, else none. */
export const followUpLead = sessionContract('POST', '/leads/:id/follow-up', 'leads:write', {
  input: z.object({ id: idString(), note: note().optional(), nextOn: dateString().optional() }),
  output: z.object({ followUpOn: dateString().nullable() }), errors: ['wrong_stage', 'lead_taken', 'past_follow_up'],
});

/** Puts a lead on an active follow-up plan, its first follow-up that many days from today; null takes it off. */
export const planLead = sessionContract('POST', '/leads/:id/plan', 'leads:write', {
  input: z.object({ id: idString(), planId: idString().nullable() }),
  output: z.object({ followUpOn: dateString().nullable() }), errors: ['unknown_plan', 'wrong_stage', 'lead_taken'],
});

/** An active quick reply's text, for the screen to open in WhatsApp with the number it already shows. Kept on the
 * timeline, and a new lead becomes contacted. */
export const quickReply = sessionContract('POST', '/leads/:id/quick-reply', 'leads:write', {
  input: z.object({ id: idString(), replyId: idString() }),
  output: z.object({ text: z.string() }), errors: ['unknown_reply', 'lead_taken', 'opted_out'],
});

/** Who a lead may be handed to, by name, for the owner picker (RAD-109, ui's RAD-122): the active people whose role sees
 * leads (leads:read), as assignLead accepts them. Only for someone who may hand leads on (leads:write at `all`, D-11), so
 * a sales manager without users:read can still choose. */
export const listLeadHolders = sessionContract('GET', '/leads/holders', 'leads:write', {
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), displayName: z.string() })) }),
});

/** How many open leads (not converted or lost) a person still owns, whatever their role is today, for a switch-off or an
 * exit (RAD-278, D-080). For someone who may hand leads on (leads:write at `all`). */
export const getHeldLeads = sessionContract('GET', '/leads/held/:owner', 'leads:write', {
  input: z.object({ owner: idString() }),
  output: z.object({ open: z.number().int() }),
});

/** Hands all of a person's open leads to another, or (`to` null) back to no one, as assignLead would each. */
export const handOverLeads = sessionContract('POST', '/leads/held/:owner', 'leads:write', {
  input: z.object({ owner: idString(), to: idString().nullable() }),
  output: z.object({}), errors: ['unknown_person', 'owner_cannot_see_leads'],
});

/** Hands a lead to a person, or (null) back to no one: only for someone who holds leads:write at `all` (D-11). A person
 * whose role lacks leads:read, or whose account isn't active, is `owner_cannot_see_leads`. */
export const assignLead = sessionContract('POST', '/leads/:id/owner', 'leads:write', {
  input: z.object({ id: idString(), owner: idString().nullable() }),
  output: z.object({}), errors: ['unknown_person', 'owner_cannot_see_leads'],
});
