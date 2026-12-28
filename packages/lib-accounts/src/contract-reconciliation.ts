// The parallel month (M5-18, RAD-167; ADR-009 §14; GL-118 to GL-139), re-exported by ./contract: a day's Vyapar
// exports compared with RadCore. Like every contract file it imports only zod and lib-common (D5).
import { dateString, idString, listInput, listOf, momentString, principalOut, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** A day's exports, each an uploaded `import` file (GL-119): the sales register (with returns), the purchase register
 * (with returns and expenses), the day book, the party balances, the cash and bank balances and the stock summary. */
export const RECONCILIATION_FILES = ['sales', 'purchases', 'daybook', 'parties', 'balances', 'stock'] as const;
const files = z.strictObject({ sales: idString(), purchases: idString(), daybook: idString(), parties: idString(), balances: idString(), stock: idString() });

/** POST /reconciliation/compare (migration:write): queues the compare of `date`, replacing the day's earlier one. A
 * reason stays with a row the new run finds again unchanged, and a marked day's mark is cleared. A signed day is refused. */
export const compareDayContract = sessionContract('POST', '/reconciliation/compare', 'migration:write', {
  input: z.object({ date: dateString(), files }), output: z.object({ date: dateString() }),
  errors: ['date_in_future', 'wrong_file_kind', 'upload_refused', 'not_ready', 'wrong_status'],
});

export const DAY_STATUSES = ['queued', 'refused', 'compared'] as const;
export const DOCUMENT_ISSUES = ['only_vyapar', 'only_radcore', 'amount', 'party', 'tax_head', 'date'] as const;
const amounts = ['taxable', 'cgst', 'sgst', 'igst', 'cess'] as const;
const groups = ['sales', 'sales_returns', 'purchases', 'purchase_returns', 'expenses'] as const;
const DOCUMENT_GROUPS = [...groups, 'receipts', 'payments'] as const;
/** Every figure a row may be: a total or a named balance, or `document.<group>` for one document. */
export const FIGURES = [
  ...groups.flatMap((g) => amounts.map((a) => `${g}.${a}` as const)), ...DOCUMENT_GROUPS.map((g) => `document.${g}` as const),
  'sales.count', 'sales.cancelled', 'round_off', 'receipts', 'payments', 'receivable', 'payable', 'balance', 'stock.qty', 'stock.value',
] as const;

/** A difference in a value: money, or a quantity to 3 places. */
const figure = z.string().regex(/^-?\d+(\.\d+)?$/);
// Purchases and the stock value are costs (RAD-89): the service masks those rows without cost:read, one row at a time,
// which the handler's cost() mask, a whole column's, can't.
const costly = z.union([figure, z.object({ masked: z.string() })]);
const row = z.object({
  id: idString(), figure: z.enum(FIGURES), name: z.string(), issue: z.enum(DOCUMENT_ISSUES).nullable(), detail: z.string().nullable(),
  vyapar: costly.nullable(), radcore: costly.nullable(), difference: costly, reason: z.string().nullable(), needsReason: z.boolean(),
});

/** Who marked a day reconciled and who signed it, each null until then. */
const signoff = {
  reconciledAt: momentString().nullable(), reconciledBy: principalOut.nullable(), signedAt: momentString().nullable(), signedBy: principalOut.nullable(),
};

/** POST /reconciliation/days/:date/reasons (migration:write, with cost:read as for marking and signing: nobody explains
 * what they can't see): one reason for one row or many, until the day is signed. */
export const giveReasonsContract = sessionContract('POST', '/reconciliation/days/:date/reasons', 'migration:write', {
  input: z.object({ date: dateString(), rowIds: z.array(idString()).min(1).max(200), reason: z.string().trim().min(1, 'Say why').max(500) }),
  output: z.object({}), errors: ['wrong_status', 'rows_changed', 'cost_read_needed'],
});

/** POST /reconciliation/days/:date/reconcile (migration:write): marks a compared day, once every difference has a reason. */
export const reconcileDayMarkContract = sessionContract('POST', '/reconciliation/days/:date/reconcile', 'migration:write', {
  input: z.object({ date: dateString() }), output: z.object({}), errors: ['wrong_status', 'reasons_missing', 'cost_read_needed'],
});

/** POST /reconciliation/weeks/sign (migration:approve): signs every marked day from Monday to Sunday, all or none. */
export const signWeekContract = sessionContract('POST', '/reconciliation/weeks/sign', 'migration:approve', {
  input: z.object({ weekStart: dateString().refine((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1, 'A week starts on a Monday') }),
  output: z.object({ signed: z.array(dateString()) }), errors: ['week_not_over', 'days_not_reconciled', 'nothing_to_sign', 'cost_read_needed'],
});

/** GET /reconciliation/days/:date (reports:read): the day's compare: where it stands, how many rows differ and how many
 * of those still need a reason, and the stock value. Its rows are at /figures. */
export const getDayContract = sessionContract('GET', '/reconciliation/days/:date', 'reports:read', {
  tx: { readOnly: true, isolation: 'repeatable read' },
  input: z.object({ date: dateString() }),
  output: z.object({
    date: dateString(), status: z.enum(DAY_STATUSES), comparedAt: momentString().nullable(),
    problems: z.array(z.object({ file: z.string(), row: z.number().int().nonnegative(), column: z.string(), message: z.string() })),
    differences: z.number().int(), unexplained: z.number().int(), stockValue: row.nullable(), ...signoff,
  }),
});

/** GET /reconciliation/days/:date/figures (reports:read): each day total, then every party, account, item and document
 * that differs, by figure then name. The stock value is on the day. */
export const listFiguresContract = sessionContract('GET', '/reconciliation/days/:date/figures', 'reports:read', {
  input: listInput(z.object({ unexplained: z.boolean().optional() })).extend({ date: dateString() }),
  output: listOf(row),
});

/** GET /reconciliation/days (reports:read): the days compared, newest first, each with how many rows differ and how
 * many of those still need a reason. */
export const listDaysContract = sessionContract('GET', '/reconciliation/days', 'reports:read', {
  input: listInput(z.object({ from: dateString().optional(), to: dateString().optional() })),
  output: listOf(z.object({ date: dateString(), status: z.enum(DAY_STATUSES), comparedAt: momentString().nullable(), differences: z.number().int(), unexplained: z.number().int(), ...signoff })),
});
