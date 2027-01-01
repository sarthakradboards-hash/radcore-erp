// The period lock and year close (M5-09, RAD-157; ADR-009 §6, §9), re-exported by ./contract. Under books:lock, with a
// reopen approved by someone else holding books:unlock (D-06; a month's lock moves either way alone, D-104). Like every contract file it imports only
// zod and lib-common (D5).
import { dateString, idString, momentString, principalOut, reason, sessionContract } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';

// What a close or a reopen can meet in the journal engine (tools/permission-reach.test.ts's ENGINE_ERRORS) and numbering.
const ENGINE = ['account_inactive', 'period_locked', 'month_filed', 'year_not_open', 'series_full'] as const;
// What a request, and its approval again, checks of the years (ADR-009 §6).
const UNLOCK = ['lock_not_back', 'year_closed', 'year_not_closed', 'later_year_closed'] as const;

/** GET /books/period (books:lock): where the lock stands, each opened year newest first with its live close, and the
 * year-end checklist a close ticks (the setting `accounts.year_end_checklist`). */
export const getPeriodContract = sessionContract('GET', '/books/period', 'books:lock', {
  input: z.object({}),
  output: z.object({
    lockedThrough: dateString().nullable(),
    years: z.array(z.object({ start: dateString(), label: z.string(),
      closed: z.object({ id: idString(), at: momentString(), by: principalOut }).nullable() })),
    checklist: z.array(z.string()),
  }),
});

/** POST /books/period/lock (books:lock): moves the lock to `through`, a day before today, forward or back (D-104). It
 * waits for the postings in flight (RC-163), and refuses `lock_moved` unless `was`, the lock the person saw, still stands. A closed year is reopened by request (POST /books/period/unlock-requests). */
export const lockPeriodContract = sessionContract('POST', '/books/period/lock', 'books:lock', {
  input: z.object({ through: dateString(), was: dateString().nullable(), reason: reason() }),
  output: z.object({ lockedThrough: dateString() }),
  errors: ['lock_in_future', 'lock_not_forward', 'lock_moved', ...UNLOCK],
});

/** POST /books/period/unlock-requests (books:lock): asks to move the lock back to `through` (`move_back`), or to reopen
 * the latest closed year with the lock going back to `through` inside it (`reopen_year`). Someone else holding
 * books:unlock decides it (`period-unlock` approvals). */
export const askUnlockContract = sessionContract('POST', '/books/period/unlock-requests', 'books:lock', {
  input: z.object({ kind: z.enum(['move_back', 'reopen_year']), through: dateString(), reason: reason() }),
  output: z.object({ id: idString(), versionHash: z.string() }),
  errors: [...UNLOCK],
});

/** A move back or a reopen, decided under books:unlock, never by its asker (D-06). A request the lock moved past is
 * stale (`version_changed`); a reopen reverses the year's close, dated its 31 March. */
export const periodUnlockApproval = approvalContracts('period-unlock', 'books:unlock', [...UNLOCK, ...ENGINE]);

/** POST /books/years/:start/close (books:lock): closes the year starting `start` (F20), once the lock is at or past its
 * 31 March, the year before is closed, the books check passes as at that day, and every checklist item is ticked.
 * Posts the `year_close` entry, moving the year's income and expenses to Retained Earnings. */
export const closeYearContract = sessionContract('POST', '/books/years/:start/close', 'books:lock', {
  input: z.object({ start: dateString().refine((d) => d.endsWith('-04-01'), 'A financial year starts on 1 April'),
    ticks: z.array(z.string().trim().min(1).max(200)).max(50), reason: reason() }),
  output: z.object({ id: idString(), entry: z.string().nullable() }),
  errors: ['lock_before_year_end', 'earlier_year_open', 'year_closed', 'checklist_incomplete', 'books_check_failed', ...ENGINE],
});
