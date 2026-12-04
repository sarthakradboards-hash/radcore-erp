// The approval contracts (maker-checker, RAD-38, ADR-001 §8b), re-exported by ./contract. Like every contract file it
// imports only zod and lib-common (D5), so the browser can load it.
import {
  defineContract, idString, listInput, listOf, momentString, principalOut, READ_TX as read, WRITE_TX as write,
} from '@radcore/lib-common';
import { z } from 'zod';

/**
 * One kind of approval's three routes (RAD-38, RC-037) under one permission: a module declares
 * `approvalContracts('purchase-order', 'purchasing:approve')` and its route file spreads `...defineApproval(contracts, spec)`.
 * getApproval's `changed` says the record no longer hashes to the requested `versionHash`: then it can only be rejected.
 * decide approves the version the screen showed, or rejects with a reason. `approvedErrors` names what the module's
 * `approved()` may refuse (`period_locked`, say), so it's a 422, never a 500; `dbErrors` maps the database's refusals.
 */
export const approvalContracts = <K extends string>(kind: K, perm: `${string}:${string}`, approvedErrors: readonly string[] = [],
  dbErrors: Readonly<Record<string, Readonly<{ code: string; message: string }>>> = {}) => {
  const request = z.object({
    id: idString(), recordId: idString(), status: z.enum(['pending', 'approved', 'rejected', 'superseded']),
    requestedBy: principalOut, requestedAt: momentString(),
    decidedBy: principalOut.nullable(), decidedAt: momentString().nullable(), reason: z.string().nullable(),
  });
  const hash = () => z.string().regex(/^[0-9a-f]{64}$/, 'Not a version');
  return Object.freeze({
    listPending: defineContract({
      method: 'GET', path: `/approvals/${kind}`, auth: 'session', perm, tx: read,
      input: listInput(z.object({})),
      output: listOf(z.object({ id: idString(), recordId: idString(), requestedBy: principalOut, requestedAt: momentString() })),
    }),
    getApproval: defineContract({
      method: 'GET', path: `/approvals/${kind}/:id`, auth: 'session', perm, tx: read,
      input: z.object({ id: idString() }),
      output: request.extend({ version: z.json(), versionHash: hash(), currentHash: hash(), changed: z.boolean() }),
    }),
    decide: defineContract({
      method: 'POST', path: `/approvals/${kind}/:id/decision`, auth: 'session', perm, tx: write,
      input: z.object({ id: idString(), decision: z.enum(['approve', 'reject']), versionHash: hash().optional(),
        reason: z.string().trim().min(1, 'Say why, in your own words').max(500).optional() })
        .refine((d) => d.decision === 'reject' || d.versionHash !== undefined, { path: ['versionHash'], error: 'Approve the version you saw' })
        .refine((d) => d.decision === 'approve' || d.reason !== undefined, { path: ['reason'], error: 'Say why, in your own words' }),
      output: z.object({ status: z.enum(['approved', 'rejected']) }),
      errors: ['own_request', 'approver_too_new', 'version_changed', 'not_pending', ...approvedErrors],
      // A refusal the database finds when approved() posts, by name (ADR-005 §9): a credit refund's checks.
      dbErrors,
    }),
  });
};
