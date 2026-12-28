// The parallel month (M5-18, RAD-167; ADR-009 §14; GL-118 to GL-139), re-exported by ./contract: a day's Vyapar
// exports compared with RadCore. Like every contract file it imports only zod and lib-common (D5).
import { cost, dateString, idString, listInput, listOf, momentString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** A day's exports, each an uploaded `import` file (GL-119): the sales register (with returns), the purchase register
 * (with returns and expenses), the day book, the party balances, the cash and bank balances and the stock summary. */
export const RECONCILIATION_FILES = ['sales', 'purchases', 'daybook', 'parties', 'balances', 'stock'] as const;
const files = z.strictObject({ sales: idString(), purchases: idString(), daybook: idString(), parties: idString(), balances: idString(), stock: idString() });

/** POST /reconciliation/compare (migration:write): queues the compare of `date`, replacing the day's earlier one. A
 * reason stays with a row the new run finds again unchanged. */
export const compareDayContract = sessionContract('POST', '/reconciliation/compare', 'migration:write', {
  input: z.object({ date: dateString(), files }), output: z.object({ date: dateString() }),
  errors: ['date_in_future', 'wrong_file_kind', 'upload_refused', 'not_ready'],
});

export const DAY_STATUSES = ['queued', 'refused', 'compared'] as const;
export const DOCUMENT_ISSUES = ['only_vyapar', 'only_radcore', 'amount', 'party', 'tax_head', 'date'] as const;
/** A difference in a value: money, or a quantity to 3 places. */
const figure = z.string().regex(/^-?\d+(\.\d+)?$/);
const row = {
  id: idString(), figure: z.string(), name: z.string(), issue: z.enum(DOCUMENT_ISSUES).nullable(), detail: z.string().nullable(),
  vyapar: figure.nullable(), radcore: figure.nullable(), difference: figure, reason: z.string().nullable(), needsReason: z.boolean(),
};

/** GET /reconciliation/days/:date (reports:read): the day's compare. `figures` are each day total, then every party,
 * account, item and document that differs; the stock value is apart, since it's a cost, masked without cost:read. */
export const getDayContract = sessionContract('GET', '/reconciliation/days/:date', 'reports:read', {
  tx: { readOnly: true, isolation: 'repeatable read' },
  input: z.object({ date: dateString() }),
  output: z.object({
    date: dateString(), status: z.enum(DAY_STATUSES), comparedAt: momentString().nullable(),
    problems: z.array(z.object({ file: z.string(), row: z.number().int().nonnegative(), column: z.string(), message: z.string() })),
    figures: z.array(z.object(row)),
    stockValue: z.object({ ...row, vyapar: cost(figure).nullable(), radcore: cost(figure).nullable(), difference: cost(figure) }).nullable(),
  }),
});

/** GET /reconciliation/days (reports:read): the days compared, newest first, each with how many rows differ and how
 * many of those still need a reason. */
export const listDaysContract = sessionContract('GET', '/reconciliation/days', 'reports:read', {
  input: listInput(z.object({ from: dateString().optional(), to: dateString().optional() })),
  output: listOf(z.object({ date: dateString(), status: z.enum(DAY_STATUSES), differences: z.number().int(), unexplained: z.number().int() })),
});
