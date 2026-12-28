// Moving from Vyapar (M5-16, RAD-162; ADR-009 §14), re-exported by ./contract: each import step's routes, under
// migration:write. The steps run in order (parties, then items, then opening stock and balances); each is lib-platform's
// import engine (ADR-001 §8b): a dry run lists every problem by row and column, and a commit writes all or nothing.
// Once the opening import is closed (closeOpeningContract), every step answers opening_closed.
import { dateString, sessionContract } from '@radcore/lib-common';
import { importContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

export * from './contract-vyapar-documents.ts';

/** Step 1, parties: POST /imports/accounts/vyapar-parties and GET /imports/accounts/vyapar-parties/:id. */
export const vyaparPartiesContract = importContract('accounts.vyapar-parties', 'migration:write', ['opening_closed']);

/** Step 5's TDS so far (M5-17, RAD-166): POST /imports/accounts/vyapar-tds and GET …/:id, after the account balances,
 * committed once. */
export const vyaparTdsContract = importContract('accounts.vyapar-tds', 'migration:write',
  ['opening_closed', 'cut_over_not_set', 'period_locked', 'year_not_open']);

/**
 * POST /opening/close (migration:approve, a second factor): closes the opening import once the owner has signed its
 * tie-out (RC-038, GL-063). The period lock moves to at least the day before the cut-over, and from then every import
 * step answers opening_closed. Nothing in the app reopens it. Refused before a cut-over date is set, before the
 * cut-over (lock_in_future), once closed, while any opening balances wait for approval (opening_pending), and until the opening stock, account balances, open
 * documents and TDS so far have each been imported (opening_incomplete).
 */
export const closeOpeningContract = sessionContract('POST', '/opening/close', 'migration:approve', {
  input: z.object({}),
  output: z.object({ closedOn: dateString(), lockedThrough: dateString() }),
  errors: ['opening_closed', 'cut_over_not_set', 'lock_in_future', 'opening_pending', 'opening_incomplete'],
});
