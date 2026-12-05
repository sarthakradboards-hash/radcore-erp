// A settlement report upload (RAD-201, ADR-013 §8), re-exported by ../contract.ts: a CSV of a card machine's settlements or the
// store's payouts, uploaded as a `statement` file and booked by the worker, all or nothing. Like every contract file it imports
// only zod and lib-common (D5).
import { idString, momentString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

export const SETTLEMENT_SOURCES = ['card', 'shopify'] as const;

/** POST /sales/settlement-imports (bank:reconcile): books an uploaded report (a ready `statement` file, CSV or Excel) whose columns are
 * `reference`, `date`, `net` and `fee`: one payout a row, the bank debited by the net and the fee as an expense. GET the import to see
 * how many were booked, held or already taken, or what refused it. */
export const importSettlements = sessionContract('POST', '/sales/settlement-imports', 'bank:reconcile', {
  input: z.object({ fileId: idString(), source: z.enum(SETTLEMENT_SOURCES) }),
  output: z.object({ id: idString() }),
  errors: ['upload_refused', 'not_ready', 'wrong_file_kind'],
});

/** GET /sales/settlement-imports/:id (bank:read): where an import stands, and every row that refused it. */
export const getSettlementImport = sessionContract('GET', '/sales/settlement-imports/:id', 'bank:read', {
  input: z.object({ id: idString() }),
  output: z.object({ id: idString(), source: z.enum(SETTLEMENT_SOURCES), status: z.enum(['queued', 'imported', 'refused']),
    booked: z.number().int().nullable(), held: z.number().int().nullable(), present: z.number().int().nullable(),
    refusals: z.array(z.object({ row: z.number().int().min(0), column: z.string(), message: z.string() })), createdAt: momentString() }),
});
