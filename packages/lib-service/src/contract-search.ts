// Search across the app and Home's numbers (RAD-208). Like every contract file it imports only zod and lib-common (D5).
// Both need only a sign-in: each part answers within the permissions the person holds for it, so a role sees only what it may read.
import { idString, READ_TX, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** What a search finds, and how many of each kind it shows at most. */
export const SEARCH_KINDS = ['party', 'invoice', 'quote', 'order', 'delivery', 'purchaseOrder', 'bill', 'lead', 'job', 'unit', 'item'] as const;
export const SEARCH_PER_KIND = 5;

/** POST /search/find, a read: the records of the kinds above that the person may read, matching by name or number (a lead by name),
 * at most 5 of each kind. What people type here can be a phone, an email or a GSTIN, so `q` travels in the body, never an address (RAD-236). */
export const search = sessionContract('POST', '/search/find', 'session:read', {
  tx: READ_TX,
  input: z.object({ q: z.string().trim().min(1).max(100) }),
  output: z.object({ hits: z.array(z.object({ kind: z.enum(SEARCH_KINDS), id: idString(), title: z.string(), detail: z.string().nullable() })) }),
});

/** What Home can count, by the name the screen words it under. */
export const HOME_NUMBER_KEYS = ['jobsOpen', 'tasksOpen', 'tasksOverdue', 'belowMinimum', 'salesDrafts', 'purchasingWaiting'] as const;

/** GET /home-numbers: the counts of what waits for this person, only for the areas their role may read. */
export const getHomeNumbers = sessionContract('GET', '/home-numbers', 'session:read', {
  input: z.object({}),
  output: z.object({ numbers: z.array(z.object({ key: z.enum(HOME_NUMBER_KEYS), count: z.number().int().min(0) })) }),
});
