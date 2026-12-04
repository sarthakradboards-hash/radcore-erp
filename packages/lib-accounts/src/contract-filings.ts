// The filed-month lock (M5-08, RAD-156; ADR-009 §5, §9; RC-012), re-exported by ./contract: a month's return marked
// filed under gst:file, after which nothing it reports changes. Like every contract file it imports only zod and
// lib-common (D5).
import { dateString, defineContract, idString, listInput, listOf, momentString, moneyString, principalOut, reason } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const gstReturn = z.enum(['gstr1', 'gstr3b']);
/** A month as YYYY-MM. */
const monthString = () => z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Enter a month as YYYY-MM');

const heads = z.object({ igst: moneyString(), cgst: moneyString(), sgst: moneyString(), cess: moneyString() });
// What a 3B's settlement, posted as it's marked filed or reversed as it's undone, may answer (ADR-010 §8).
const SETTLEMENT = ['credit_time_barred', 'cash_ledger_short', 'reclaim_exceeds_reversed', 'period_locked', 'month_filed', 'year_not_open', 'account_inactive', 'series_full'] as const;

const filing = z.object({
  id: idString(), return: gstReturn, month: monthString(), arn: z.string(), filedOn: dateString(), snapshotSha256: z.string(),
  markedAt: momentString(), markedBy: principalOut, undone: z.boolean(),
});

/** GET /gst/filings (gst:returns): the filings marked, newest month first, undone ones too; by return. */
export const listGstFilings = defineContract({
  method: 'GET', path: '/gst/filings', auth: 'session', perm: 'gst:returns', tx: read,
  input: listInput(z.object({ return: gstReturn.optional() })), output: listOf(filing),
});

/** POST /gst/filings (gst:file): marks `return` filed for `month`, with the ARN the portal gave and the day it was
 * filed, and keeps what the books said (the snapshot). Only an ended month, the month after the last one filed for that
 * return or `gst.filing_start`'s. It waits for the postings in flight (ADR-009 §7). */
export const markGstFiling = defineContract({
  method: 'POST', path: '/gst/filings', auth: 'session', perm: 'gst:file', tx: write,
  input: z.object({ return: gstReturn, month: monthString(), arn: z.string().trim().min(1, 'Enter the ARN').max(40), filedOn: dateString(),
    // 3B's 5.1, as the portal worked it out: paid from the GST Cash Ledger at the settlement (ADR-010 §8). 0 left out.
    interest: heads.optional(), lateFee: heads.optional() })
    .refine((f) => f.return === 'gstr3b' || (f.interest === undefined && f.lateFee === undefined),
      { path: ['interest'], message: 'Interest and late fee are 3B’s' }),
  output: z.object({ id: idString() }),
  errors: ['month_not_ended', 'filing_gap', 'filing_start_not_set', 'already_filed', 'date_in_future', 'filed_before_month_end',
    'filing_before_cut_over', ...SETTLEMENT],
  dbErrors: { '23505:ux_gst_filings_live': { code: 'already_filed', message: 'This return is already filed for that month' } },
});

// What asking to undo a filing, and its approval again, checks (ADR-009 §5).
const UNDO = ['filing_undone', 'not_latest_filing'] as const;

/** POST /gst/filings/:id/undo-requests (gst:file): asks to undo the latest live filing of its return, with the reason.
 * Someone else holding books:unlock decides it (`gst-filing-undo` approvals, D-06). */
export const askFilingUndo = defineContract({
  method: 'POST', path: '/gst/filings/:id/undo-requests', auth: 'session', perm: 'gst:file', tx: write,
  input: z.object({ id: idString(), reason: reason() }),
  output: z.object({ id: idString(), versionHash: z.string() }),
  errors: [...UNDO],
});

/** An undo, decided under books:unlock, never by its asker (D-06): it marks the filing undone (its row and snapshot
 * stay) and moves that return's lock back to the month before. A request a later filing made stale is refused
 * (`version_changed`). */
export const filingUndoApproval = approvalContracts('gst-filing-undo', 'books:unlock', [...UNDO, ...SETTLEMENT]);
