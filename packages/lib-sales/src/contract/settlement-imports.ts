// A settlement report upload (RAD-201, ADR-013 §8), re-exported by ../contract.ts: a CSV of a card machine's settlements or the
// store's payouts, uploaded as a `statement` file and booked by the worker, all or nothing. Like every contract file it imports
// only zod and lib-common (D5).
import { idString, listInput, listOf, momentString, moneyString, principalOut, reason, sessionContract } from '@radcore/lib-common';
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

/** GET /sales/settlement-imports (bank:read): the imports newest first, a page at a time, to find an older one to look at or undo. */
export const listSettlementImports = sessionContract('GET', '/sales/settlement-imports', 'bank:read', {
  input: listInput(z.object({})),
  output: listOf(z.object({ id: idString(), source: z.enum(SETTLEMENT_SOURCES), filename: z.string().nullable(),
    status: z.enum(['queued', 'imported', 'refused', 'undone']), booked: z.number().int().nullable(), held: z.number().int().nullable(),
    present: z.number().int().nullable(), createdAt: momentString(), createdBy: principalOut })),
});

/** GET /sales/settlement-imports/:id (bank:read): where an import stands, and every row that refused it. */
export const getSettlementImport = sessionContract('GET', '/sales/settlement-imports/:id', 'bank:read', {
  input: z.object({ id: idString() }),
  output: z.object({ id: idString(), source: z.enum(SETTLEMENT_SOURCES), status: z.enum(['queued', 'imported', 'refused', 'undone']),
    booked: z.number().int().nullable(), held: z.number().int().nullable(), present: z.number().int().nullable(),
    refusals: z.array(z.object({ row: z.number().int().min(0), column: z.string(), message: z.string() })), createdAt: momentString() }),
});

const REASONS = z.array(z.object({ code: z.string(), message: z.string() }));

/** GET /bank/held-payouts (bank:reconcile): the payouts (card machine or Shopify) the books could not take as they stood, newest 200,
 * each with why. A payout is accounts' work, so it is listed here, not with the online orders. */
export const listHeldPayouts = sessionContract('GET', '/bank/held-payouts', 'bank:reconcile', {
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ id: idString(), channel: z.enum(SETTLEMENT_SOURCES), reference: z.string(), paidOn: z.string(),
    net: moneyString({ signed: true }), fee: moneyString({ signed: true }), reasons: REASONS, createdAt: momentString() })) }),
});

/** POST /bank/held-payouts/:id/close (bank:reconcile): a held payout booked by hand, closed with the reason; nothing is booked by it. */
/** POST /sales/settlement-imports/:id/undo (bank:reconcile): an imported report undone as a whole, with the reason. Every entry it booked is
 * reversed (dated today), its held payouts are closed and its payouts marked undone, so the same references can be imported again, as
 * the right kind. Nothing is deleted: the entries, their reversals and the payouts stay as the history. Refused when a booked payout's
 * bank line is matched on a statement (unmatch it first) and when the import is not `imported` (undone already, or refused). */
export const undoSettlementImport = sessionContract('POST', '/sales/settlement-imports/:id/undo', 'bank:reconcile', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({ leftBookedByHand: z.number().int() }),
  errors: ['wrong_status', 'bank_matched', 'undo_unavailable', 'period_locked', 'year_not_open', 'month_filed'],
});

export const closeHeldPayout = sessionContract('POST', '/bank/held-payouts/:id/close', 'bank:reconcile', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});
