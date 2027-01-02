// Estimates (ADR-011 §2, §6, §7; W5 RAD-184), re-exported by contract.ts: a job in `quote` is priced under estimates:write,
// sent (`approval`, the lines frozen with a hash), revised, answered, or found not worth repairing. Prices are only here
// (estimates:read), never in the job card's or a technician's contracts. Like every contract file it imports only zod and
// lib-common (D5).
import { idString, momentString, moneyString, reason, sessionContract, unitPriceString } from '@radcore/lib-common';
import { z } from 'zod';

const line = z.object({
  kind: z.enum(['part', 'service']),
  /** A part (kind `part`, a catalog part of the job's type) or a service item (kind `service`, not stocked: the service charge). */
  itemId: idString(),
  count: z.number().int().min(1).max(99),
  rate: unitPriceString(),
  /** Under warranty, a line costs 0 (ADR-011 §4). Set by the service from the job, never taken from a request. */
  warranty: z.boolean(),
});

/**
 * GET /jobs/:id/estimate (estimates:read): the job's latest estimate version with its lines and total, or, when none is
 * made, the parts picked at diagnosis at their list rate for the job's customer, to start from (`version` null).
 */
export const getEstimate = sessionContract('GET', '/jobs/:id/estimate', 'estimates:read', {
  input: z.object({ id: idString(), draft: z.array(line.omit({ warranty: true })).max(50).optional() }),
  output: z.object({
    /** The job is under warranty: every line costs nothing. */
    warranty: z.boolean(),
    version: z.number().int().nullable(),
    status: z.enum(['draft', 'sent', 'approved', 'declined']).nullable(),
    /** `noListRate`: no price list holds the item, so billing the job will need an approval (false under warranty). */
    lines: z.array(line.extend({ sku: z.string(), name: z.string(), amount: moneyString(), noListRate: z.boolean() })),
    /** Before GST. */
    total: moneyString(),
    /** GST and the total with it, as the invoice would have them today; null with no lines or where an HSN has no rate. */
    gst: z.object({ tax: moneyString(), roundOff: moneyString({ signed: true }), total: moneyString() }).nullable(),
    /** Why there is no GST: an HSN on the lines has no rate today, which billing would be refused for. */
    gstNote: z.string().nullable(),
    /** What the hand-back bill will ask, GST and all, once the job is repaired and ready with its estimate approved; null before that, and where an HSN has no GST rate today. */
    amountDue: moneyString().nullable(),
    /** After a declined or unsent change: what the approved estimate bills, or the bill once made, GST and all; null otherwise. */
    approvedStill: moneyString().nullable(),
    /** The service items a service line may name. */
    charges: z.array(z.object({ itemId: idString(), name: z.string() })),
    answer: z.object({ at: momentString(), how: z.enum(['phone', 'in_person', 'link']), reason: z.string().nullable() }).nullable(),
  }),
});

/** PUT /jobs/:id/estimate (estimates:write; job in `quote`): the draft's lines rewritten whole, a new version if none is open. A warranty job's lines are all marked warranty at rate 0; no request sets the mark. */
export const putEstimate = sessionContract('PUT', '/jobs/:id/estimate', 'estimates:write', {
  input: z.object({ id: idString(), lines: z.array(line.omit({ warranty: true })).max(50) }),
  output: z.object({}),
  errors: ['wrong_status', 'not_a_part', 'not_a_charge'],
});

/** POST /jobs/:id/estimate/send (estimates:write): the draft frozen with a hash of what the customer is shown, the job `quote` → `approval`. */
export const sendEstimate = sessionContract('POST', '/jobs/:id/estimate/send', 'estimates:write', {
  input: z.object({ id: idString() }), output: z.object({}),
  errors: ['wrong_status', 'empty_estimate', 'fitted_part_changed'],
});

/** POST /jobs/:id/estimate/revise (estimates:write): before an answer, the sent version is set aside and a draft of the next version made from it; `approval` → `quote`. */
export const reviseEstimate = sessionContract('POST', '/jobs/:id/estimate/revise', 'estimates:write', {
  input: z.object({ id: idString() }), output: z.object({}),
  errors: ['wrong_status'],
});

/** POST /jobs/:id/estimate/answer (estimates:write): the customer's answer to that version, recorded for them. Approved: `approval` → `repair`. Declined, with a reason: → `ready`, not repaired. */
export const answerEstimate = sessionContract('POST', '/jobs/:id/estimate/answer', 'estimates:write', {
  input: z.object({
    id: idString(), version: z.number().int().min(1), how: z.enum(['phone', 'in_person']),
    answer: z.discriminatedUnion('result', [z.object({ result: z.literal('approved') }), z.object({ result: z.literal('declined'), reason: reason() })]),
  }),
  output: z.object({}),
  errors: ['wrong_status', 'version_changed'],
});

/** POST /jobs/:id/not-worth-repairing (estimates:write; job in `quote`): the job goes to `ready`, not repaired, with the reason; nothing to pay. */
export const markNotWorthRepairing = sessionContract('POST', '/jobs/:id/not-worth-repairing', 'estimates:write', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}),
  errors: ['wrong_status'],
});
