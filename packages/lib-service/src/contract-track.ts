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

/** A job, for whoever holds its link (`service.track`): its number, where it stands, and the estimate while one is waiting. */
export const viewJobLink = defineContract({
  method: 'POST', path: '/l/job', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: read,
  input: z.object({ token: linkToken() }),
  output: z.object({
    number: z.string().nullable(),
    status: z.string(),
    /** Once the job is `ready`: whether it was repaired. */
    outcome: z.enum(['repaired', 'not_repaired']).nullable(),
    estimate: z.object({
      version: z.number().int(),
      lines: z.array(z.object({ lineNo: z.number().int(), name: z.string(), count: z.number().int(), rate: unitPriceString(), amount: moneyString() })),
      total: moneyString(),
    }).nullable(),
  }),
});

/** The customer declines the estimate they were shown, with a reason: the job goes to `ready`, not repaired. */
export const declineJobLink = defineContract({
  method: 'POST', path: '/l/job/decline', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: write,
  input: z.object({ token: linkToken(), version: z.number().int().min(1), reason: reason() }),
  output: z.object({}),
  errors: ['wrong_status', 'version_changed'],
});

/** The customer approves the estimate they were shown by typing their name and ticking that they agree: the job goes to `repair`. */
export const approveJobLink = defineContract({
  method: 'POST', path: '/l/job/approve', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: write,
  input: z.object({ token: linkToken(), version: z.number().int().min(1), name: z.string().trim().min(1).max(100), agreed: z.literal(true) }),
  output: z.object({}),
  errors: ['wrong_status', 'version_changed'],
});

/** The payment receipts of the job's hand-back bill, for whoever holds its link: number, date and amount, nothing of the account or the payer. */
export const viewJobReceipts = defineContract({
  method: 'POST', path: '/l/job/receipts', auth: 'link', action: 'service.track', rateLimit: 'token-link', perm: null, tx: read,
  input: z.object({ token: linkToken() }),
  output: z.object({ receipts: z.array(z.object({ number: z.string(), businessDate: dateString(), amount: moneyString() })) }),
});
