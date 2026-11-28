// The accounts reports (M5-14, RAD-160; ADR-009 §13; RC-176), re-exported by ./contract. Each is a GET under
// reports:read. A report of several figures reads in one read-only REPEATABLE READ snapshot, as the books check does
// (ADR-006 §7). Like every contract file it imports only zod and lib-common (D5).
import { ACCOUNT_TYPES, dateString, defineContract, idString, moneyString } from '@radcore/lib-common';
import { z } from 'zod';

const snapshot = { readOnly: true, isolation: 'repeatable read' } as const;
// An account can sit on its unusual side (a bank overdrawn, a sale returned), and a year can make a loss.
const signed = () => moneyString({ signed: true });

/** An account's line on a statement, with its parent so the screen can group sub-accounts under it. */
const accountRow = {
  accountId: idString(), code: z.string().nullable(), name: z.string(), type: z.enum(ACCOUNT_TYPES), parentId: idString().nullable(),
};

/** GET /reports/trial-balance (reports:read): every account with a balance as at `asAt` (today when left out), its
 * debits less credits shown on its side, and the two columns' totals, which are equal when the books balance. */
export const trialBalanceContract = defineContract({
  method: 'GET', path: '/reports/trial-balance', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: z.object({ asAt: dateString().optional() }),
  output: z.object({
    asAt: dateString(),
    accounts: z.array(z.object({ ...accountRow, debit: moneyString(), credit: moneyString() })),
    totals: z.object({ debit: moneyString(), credit: moneyString() }),
  }),
});

/** GET /reports/profit-and-loss (reports:read): each income and expense account's movement from `from` to `to`, and
 * the profit (a loss below zero). A closed year reads without its `year_close` entry and that entry's reversal
 * (ADR-009 §6), so its P&L stays what it was before the close. */
export const profitAndLossContract = defineContract({
  method: 'GET', path: '/reports/profit-and-loss', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: z.object({ from: dateString(), to: dateString() }),
  output: z.object({
    from: dateString(), to: dateString(),
    income: z.array(z.object({ ...accountRow, amount: signed() })),
    expenses: z.array(z.object({ ...accountRow, amount: signed() })),
    totals: z.object({ income: signed(), expenses: signed(), profit: signed() }),
  }),
  errors: ['from_after_to'],
});

/** GET /reports/balance-sheet (reports:read): each asset, liability and equity account's balance as at `asAt` (today
 * when left out), and the profit not yet closed into Retained Earnings (every unclosed year's, to the date). Assets
 * equal liabilities, equity and that profit when the books balance. */
export const balanceSheetContract = defineContract({
  method: 'GET', path: '/reports/balance-sheet', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: z.object({ asAt: dateString().optional() }),
  output: z.object({
    asAt: dateString(),
    assets: z.array(z.object({ ...accountRow, amount: signed() })),
    liabilities: z.array(z.object({ ...accountRow, amount: signed() })),
    equity: z.array(z.object({ ...accountRow, amount: signed() })),
    totals: z.object({ assets: signed(), liabilities: signed(), equity: signed(), profitNotClosed: signed() }),
  }),
});
