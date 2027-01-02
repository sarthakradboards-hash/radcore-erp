// A job's tracking link (ADR-011 §7; W5 RAD-184, ADR-001 §6a, §7a), re-exported by contract.ts: made under jobs:share, it shows
// the job's status in the customer's words and its estimate once sent, and lets the customer decline it with a reason. It shows
// no staff name, cost or internal note. Like every contract file it imports only zod and lib-common (D5).
import { dateString, defineContract, idString, momentString, moneyString, reason, READ_TX as read, sessionContract, unitPriceString, WRITE_TX as write } from '@radcore/lib-common';
import { linkToken } from '@radcore/lib-platform/contract';
import { z } from 'zod';

/** POST /jobs/:id/links (jobs:share): a fresh link to the job, its token shown this once (only its hash is kept). */
export const shareJob = sessionContract('POST', '/jobs/:id/links', 'jobs:share', {
  storesAnswer: false,
  input: z.object({ id: idString() }), output: z.object({ id: idString(), token: z.string(), path: z.string(), expiresAt: momentString() }),
});

const estimate = z.object({
  version: z.number().int(),
  lines: z.array(z.object({ lineNo: z.number().int(), name: z.string(), count: z.number().int(), rate: unitPriceString(), amount: moneyString() })),
  /** Before GST. */
  total: moneyString(),
  /** GST and the total with it, as the invoice would have them today; null where an HSN has no rate. */
  gst: z.object({ tax: moneyString(), roundOff: moneyString({ signed: true }), total: moneyString() }).nullable(),
});

/** A job, for whoever holds its link (`service.track`): its number, where it stands, and the estimate while one is waiting. */
export const viewJobLink = defineContract({
  method: 'POST', path: '/l/job', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: read,
  input: z.object({ token: linkToken() }),
  output: z.object({
    number: z.string().nullable(),
    status: z.string(),
    /** Once the job is `ready`: whether it was repaired. */
    outcome: z.enum(['repaired', 'not_repaired']).nullable(),
    model: z.string(),
    receivedAt: momentString(),
    /** The estimate while one waits for an answer (sent, the job in approval). */
    estimate: estimate.nullable(),
    /** Documents by stage, each only once it exists: the receipt from receiving, the quotation once sent (and after its answer). */
    receipt: z.object({ serialNo: z.string().nullable(), colour: z.string().nullable(), issue: z.string(), itemsLeft: z.array(z.string()) }).nullable(),
    quotation: estimate.extend({ status: z.enum(['sent', 'approved', 'declined']) }).nullable(),
    /** What to pay when a repaired job is ready: its approved estimate's total. */
    amountDue: moneyString().nullable(),
    /** After a declined or unsent change: what the approved estimate bills, or the bill once made, GST and all; null otherwise. */
    approvedStill: moneyString().nullable(),
    /** Photos may be added while the job is still received, awaiting diagnosis; how many it holds (of 3). */
    canAddPhotos: z.boolean(),
    photos: z.number().int(),
  }),
});

/** The customer declines the estimate they were shown, with a reason: the job goes to `ready`, not repaired. */
export const declineJobLink = defineContract({
  method: 'POST', path: '/l/job/decline', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: write,
  input: z.object({ token: linkToken(), version: z.number().int().min(1), reason: reason() }),
  output: z.object({}),
  errors: ['wrong_status', 'version_changed'],
});

/** The customer approves the estimate they were shown by typing their name, ticking that they agree and drawing their
 * signature (uploaded before, at /l/job/signature): the job goes to `repair`. */
export const approveJobLink = defineContract({
  method: 'POST', path: '/l/job/approve', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: write,
  input: z.object({ token: linkToken(), version: z.number().int().min(1), name: z.string().trim().min(1).max(100), agreed: z.literal(true) }),
  output: z.object({}),
  errors: ['wrong_status', 'version_changed', 'signature_missing', 'not_ready', 'upload_refused'],
});

const upload = z.object({
  token: linkToken(),
  filename: z.string().trim().min(1, 'Name the file').max(255).regex(/^[^\p{Cc}]+$/u, 'Not a file name'),
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic'], { error: "This kind of file isn't accepted here" }),
});
const holder = { method: 'POST', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: write } as const;

/** POST /l/job/photo: a 5-minute presigned upload for one more photo (at most 3 on a job), its row written now under the job's lock.
 * Only while the job is `diagnosis` (received, awaiting diagnosis). */
export const startJobPhoto = defineContract({ ...holder, path: '/l/job/photo', storesAnswer: false, input: upload,
  output: z.object({ id: idString(), url: z.url(), fields: z.record(z.string(), z.string()) }), errors: ['too_many_files', 'wrong_status'] });
/** POST /l/job/signature: a 5-minute presigned upload for the signature on the sent version, a PNG; one drawn again replaces it.
 * One made just before the link expires can be posted for up to 5 minutes after; it stays unused, as confirming and approving need a live link. */
export const startJobSignature = defineContract({ ...holder, path: '/l/job/signature', storesAnswer: false,
  input: upload.extend({ version: z.number().int().min(1), contentType: z.literal('image/png') }),
  output: z.object({ id: idString(), url: z.url(), fields: z.record(z.string(), z.string()) }), errors: ['wrong_status', 'version_changed'] });
/** POST /l/job/photos/confirm: sends every photo of the job uploaded so far, and its drawn signature, to their check. */
export const confirmJobPhotos = defineContract({ ...holder, path: '/l/job/photos/confirm', input: z.object({ token: linkToken() }), output: z.object({}) });
/** The payment receipts of the job's hand-back bill, for whoever holds its link: number, date and amount, nothing of the account or the payer. */
export const viewJobReceipts = defineContract({
  method: 'POST', path: '/l/job/receipts', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: read,
  input: z.object({ token: linkToken() }),
  output: z.object({ receipts: z.array(z.object({ number: z.string(), businessDate: dateString(), amount: moneyString() })) }),
});
