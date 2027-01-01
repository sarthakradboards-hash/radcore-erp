// The approval contracts (maker-checker, RAD-38, ADR-001 §8b), re-exported by ./contract. Like every contract file it
// imports only zod and lib-common (D5), so the browser can load it.
import { dateString, idString, listInput, listOf, moneyString, momentString, principalOut, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** What a waiting request is about, for its row in the queue (RAD-272): no part of the version or its hash. `ref` is a
 * number that exists while the record waits, often another document's; `why` holds codes the screen words. */
const approvalAbout = z.object({ name: z.string().nullable(), ref: z.string().nullable(), date: dateString().nullable(),
  amount: moneyString({ signed: true }).nullable(), why: z.array(z.object({ code: z.string(), amount: moneyString().nullable() })),
  note: z.string().nullable() });
export type ApprovalAbout = z.input<typeof approvalAbout>;

/**
 * One kind of approval's four routes (RAD-38, RC-037) under one permission: a module declares
 * `approvalContracts('purchase-order', 'purchasing:approve')` and its route file spreads `...defineApproval(contracts, spec)`.
 * countPending counts what listPending lists, for Home's waiting counts (RAD-194). getApproval's `changed` says the record no longer hashes to the requested `versionHash`: then it can only be rejected.
 * decide approves the version the screen showed, or rejects with a reason. `viewErrors` names what looking at one may refuse (`cost_read_needed`, RAD-232); `approvedErrors` names what the module's
 * `approved()` may refuse (`period_locked`, say), so it's a 422, never a 500; `dbErrors` maps the database's refusals.
 */
export const approvalContracts = <K extends string>(kind: K, perm: `${string}:${string}`, approvedErrors: readonly string[] = [],
  dbErrors: Readonly<Record<string, Readonly<{ code: string; message: string }>>> = {}, viewErrors: readonly string[] = []) => {
  const request = z.object({
    id: idString(), recordId: idString(), status: z.enum(['pending', 'approved', 'rejected', 'superseded']),
    requestedBy: principalOut, requestedAt: momentString(),
    decidedBy: principalOut.nullable(), decidedAt: momentString().nullable(), reason: z.string().nullable(),
  });
  const hash = () => z.string().regex(/^[0-9a-f]{64}$/, 'Not a version');
  return Object.freeze({
    listPending: sessionContract('GET', `/approvals/${kind}`, perm, { input: listInput(z.object({})),
      output: listOf(z.object({ id: idString(), recordId: idString(), requestedBy: principalOut, requestedAt: momentString(), about: approvalAbout.nullable(),
        // Why what's asked can't be worked out now: it can then only be rejected.
        blocked: z.string().nullable() })),
    }),
    countPending: sessionContract('GET', `/approval-counts/${kind}`, perm, { input: z.object({}),
      output: z.object({ pending: z.number().int().nonnegative() }),
    }),
    getApproval: sessionContract('GET', `/approvals/${kind}/:id`, perm, { input: z.object({ id: idString() }), errors: viewErrors,
      output: request.extend({ version: z.json(), versionHash: hash(), currentHash: hash(), changed: z.boolean(), blocked: z.string().nullable() }),
    }),
    decide: sessionContract('POST', `/approvals/${kind}/:id/decision`, perm, {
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
