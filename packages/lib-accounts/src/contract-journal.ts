// The journal's own writes (RC-093, D-106), re-exported by ./contract. Like every contract file it imports only zod and
// lib-common (D5).
import { dateString, dec, idString, momentString, moneyString, reason, sessionContract } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { BANK_MATCHED_DB_ERROR, datedReason } from './contract-bank.ts';

/** A manual journal's line: one account, and a debit or a credit above zero. */
const manualLine = z.object({ accountId: idString(), debit: moneyString().optional(), credit: moneyString().optional() })
  .refine((l) => (l.debit === undefined) !== (l.credit === undefined), 'Enter a debit or a credit, not both')
  // Judged only once the amount is money: dec() throws on anything else (as recordAdSpend's did, RAD-110).
  .refine((l) => !moneyString().safeParse(l.debit ?? l.credit ?? '0').success || dec(l.debit ?? l.credit ?? '0').gt(0),
    'Enter an amount above zero');

/** POST /journal (journal:post): a manual journal on ordinary accounts, with the reason it was made (RC-093). */
export const postJournal = sessionContract('POST', '/journal', 'journal:post', {
  input: z.object({ businessDate: dateString(), reason: reason(), lines: z.array(manualLine).min(2, 'Enter two lines or more').max(200) }),
  // pending_approval: `id` is the waiting journal's, and its entry takes the same id when it posts (D-106).
  output: z.object({ id: idString(), status: z.enum(['posted', 'pending_approval']), number: z.string().nullable() }),
  errors: ['control_account', 'unbalanced', 'invalid_line', 'unknown_account', 'account_inactive', 'period_locked',
    'year_not_open'],
});

/** GET /journal-requests (journal:post): the caller's own journals that haven't posted (D-106), newest first: a
 * refused one says why, the rest wait. */
export const listOwnJournalRequests = sessionContract('GET', '/journal-requests', 'journal:post', {
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), businessDate: dateString(), reason: z.string(), amount: moneyString(),
    rejection: z.object({ reason: z.string().nullable(), at: momentString() }).nullable() })) }),
});

/** POST /journal/:id/reverse (journal:reverse): a manual journal's lines swapped, dated `businessDate`, with the reason.
 * A document's entry is reversed by cancelling the document, never here (ADR-006 §3): reverse_through_document. */
export const reverseJournal = sessionContract('POST', '/journal/:id/reverse', 'journal:reverse', {
  input: datedReason(),
  output: z.object({ id: idString(), number: z.string() }),
  errors: ['reverse_through_document', 'already_reversed', 'reversal_not_reversible', 'period_locked', 'month_filed', 'year_not_open', 'bank_matched'],
  dbErrors: BANK_MATCHED_DB_ERROR,
});

/** A person's manual journal, approved by another under journal:approve (D-106): the approval posts it. */
export const manualJournalApproval = approvalContracts('manual-journal', 'journal:approve',
  ['control_account', 'unbalanced', 'invalid_line', 'unknown_account', 'account_inactive', 'period_locked', 'month_filed',
    'year_not_open', 'series_full']);
