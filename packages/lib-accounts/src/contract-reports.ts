// The accounts reports (M5-14, RAD-160; ADR-009 §13; RC-176), re-exported by ./contract. Each is a GET under
// reports:read. A report of several figures reads in one read-only REPEATABLE READ snapshot, as the books check does
// (ADR-006 §7). Like every contract file it imports only zod and lib-common (D5).
import { ACCOUNT_TYPES, cost, dateString, defineContract, ENTRY_KINDS, idString, listInput, listOf, moneyString } from '@radcore/lib-common';
import { exportContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const snapshot = { readOnly: true, isolation: 'repeatable read' } as const;
// An account can sit on its unusual side (a bank overdrawn, a sale returned), and a year can make a loss.
const signed = () => moneyString({ signed: true });

/** An account's line on a statement, with its parent so the screen can group sub-accounts under it. */
const accountRow = {
  accountId: idString(), code: z.string().nullable(), name: z.string(), type: z.enum(ACCOUNT_TYPES), parentId: idString().nullable(),
};

const asAtFilter = z.object({ asAt: dateString().optional() });

/** GET /reports/trial-balance (reports:read): every account with a balance as at `asAt` (today when left out), its
 * debits less credits shown on its side, and the two columns' totals, which are equal when the books balance. */
export const trialBalanceContract = defineContract({
  method: 'GET', path: '/reports/trial-balance', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: asAtFilter,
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
  input: asAtFilter,
  output: z.object({
    asAt: dateString(),
    assets: z.array(z.object({ ...accountRow, amount: signed() })),
    liabilities: z.array(z.object({ ...accountRow, amount: signed() })),
    equity: z.array(z.object({ ...accountRow, amount: signed() })),
    totals: z.object({ assets: signed(), liabilities: signed(), equity: signed(), profitNotClosed: signed() }),
  }),
});

/** A date range a report can't be read without: both ends, the first not after the last. */
const range = { from: dateString(), to: dateString() };
const ordered = (r: { from: string; to: string }) => r.from <= r.to;
const RANGE_ERROR = { error: 'The start date is after the end date', path: ['to'] };

const accountRange = z.object({ accountId: idString(), ...range }).refine(ordered, RANGE_ERROR);
const partyRange = z.object({ partyId: idString(), ...range }).refine(ordered, RANGE_ERROR);
const dates = z.object(range).refine(ordered, RANGE_ERROR);

/** A ledger line: the entry it's in, what posted it, and the balance after it, debits less credits. */
const ledgerLine = z.object({
  journalLineId: idString(), entryId: idString(), entryNumber: z.string(), kind: z.enum(ENTRY_KINDS), businessDate: dateString(),
  source: z.object({ table: z.string(), id: idString() }), accountId: idString(), accountName: z.string(), partyId: idString().nullable(),
  debit: moneyString(), credit: moneyString(), balance: signed(),
});
/** A ledger's page, with the range's opening and closing balances and totals: each the same whichever page is read. */
const ledgerOut = listOf(ledgerLine).extend({
  opening: signed(), closing: signed(), totals: z.object({ debit: moneyString(), credit: moneyString() }),
});

/** GET /reports/ledger (reports:read): an account's lines over the dates, oldest first by business date then line, a
 * page at a time, each with the running balance. A page's balance starts from one aggregate of every line before it,
 * so the second page opens at the first page's closing balance. */
export const accountLedgerContract = defineContract({
  method: 'GET', path: '/reports/ledger', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: listInput(accountRange),
  output: ledgerOut,
});

/** GET /reports/party-ledger (reports:read): a party's lines on every account over the dates (what they owe, and what
 * is owed to them), as the account ledger pages them. Positive balances are owed by the party. */
export const partyLedgerContract = defineContract({
  method: 'GET', path: '/reports/party-ledger', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: listInput(partyRange),
  output: ledgerOut,
});

/** GET /reports/cash-book (reports:read): the cash book or a bank book, a money account's ledger (Cash, or an account
 * under Bank) paged as the account ledger is, each line with its entry's other side: the party, else the other accounts
 * it posts to. Any other account is `not_money_account`. */
export const cashBookContract = defineContract({
  method: 'GET', path: '/reports/cash-book', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: listInput(accountRange),
  output: ledgerOut.extend({ items: z.array(ledgerLine.extend({ otherSide: z.string() })) }),
  errors: ['not_money_account'],
});

/** GET /reports/day-book (reports:read): every entry over the dates with its lines, oldest first by business date then
 * entry, a page of entries at a time, and the range's debit and credit totals. */
export const dayBookContract = defineContract({
  method: 'GET', path: '/reports/day-book', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: listInput(dates),
  output: listOf(z.object({
    entryId: idString(), entryNumber: z.string(), kind: z.enum(ENTRY_KINDS), businessDate: dateString(),
    source: z.object({ table: z.string(), id: idString() }), reversesEntryId: idString().nullable(),
    lines: z.array(z.object({ accountId: idString(), accountName: z.string(), partyId: idString().nullable(), debit: moneyString(), credit: moneyString() })),
  })).extend({ totals: z.object({ debit: moneyString(), credit: moneyString() }) }),
});

/** What a party owes, or is owed, split by how long its bills are overdue. `notOnABill` is the rest of the balance:
 * receipts or payments applied to no bill, opening balances and journals (ADR-005 §7a), so the columns add up to it. */
const aged = {
  balance: signed(), notDue: moneyString(), days1to30: moneyString(), days31to60: moneyString(), days61to90: moneyString(),
  over90: moneyString(), notOnABill: signed(),
};

const ageingFilter = z.object({ side: z.enum(['receivable', 'payable']), on: dateString().optional() });

/** GET /reports/ageing (reports:read): receivables (what customers owe, on Debtors) or payables (what's owed to
 * suppliers, on Creditors), a page of parties at a time by name, each with its open bills by days past due as at `on`
 * (today when left out, never before today: `ageing_in_past`), and the whole side's totals. Each bill is what's open on it
 * now; `on` only counts the days. */
export const ageingContract = defineContract({
  method: 'GET', path: '/reports/ageing', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: listInput(ageingFilter),
  output: listOf(z.object({ partyId: idString(), name: z.string(), ...aged })).extend({ on: dateString(), totals: z.object(aged) }),
  errors: ['ageing_in_past'],
});

/** What a bill or a customer earned: its sales, the cost of the goods it sold (cost(), masked without cost:read), and the
 * difference. A credit note's are below zero. */
const earned = { sales: signed(), cost: cost(signed()), profit: cost(signed()) };

/** GET /reports/profit-by-bill (reports:read): each invoice and credit note dated in the range, oldest first, a page at a
 * time, with its Sales and its Cost of Goods Sold from its own entries (ADR-006: cost moves at the invoice), a
 * cancelled one netting to nothing with its reversal; and the range's totals. */
export const profitByBillContract = defineContract({
  method: 'GET', path: '/reports/profit-by-bill', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: listInput(dates),
  output: listOf(z.object({ source: z.object({ table: z.enum(['invoices', 'credit_notes']), id: idString() }), number: z.string().nullable(),
    businessDate: dateString(), partyId: idString().nullable(), partyName: z.string().nullable(), ...earned }))
    .extend({ totals: z.object(earned) }),
});

/** GET /reports/profit-by-customer (reports:read): the same over the range, summed by the customer on each bill's
 * Debtors line, a page of customers at a time by name; and the range's totals. */
export const profitByCustomerContract = defineContract({
  method: 'GET', path: '/reports/profit-by-customer', auth: 'session', perm: 'reports:read', tx: snapshot,
  input: listInput(dates),
  output: listOf(z.object({ partyId: idString(), name: z.string(), ...earned })).extend({ totals: z.object(earned) }),
});

// Each statement's export (ADR-009 §13): POST /accounts/<report>/exports under reports:read, its filter the report's own
// GET input (paging aside), run by lib-platform's export job in one REPEATABLE READ snapshot. The CSV keeps
// csv-stringify's escape_formulas (ADR-002 Exports). Its columns, in order, are each row's keys.
const LEDGER_COLUMNS = ['Date', 'Entry', 'Kind', 'Account', 'Party', 'Debit', 'Credit', 'Balance'] as const;
/** POST /accounts/trial-balance/exports: each account's balance on its side, then the totals. */
export const trialBalanceExport = exportContract('accounts.trial-balance', 'reports:read', asAtFilter,
  ['Code', 'Account', 'Type', 'Debit', 'Credit']);
/** POST /accounts/profit-and-loss/exports: the income, then the expenses, each with its total, then the profit. */
export const profitAndLossExport = exportContract('accounts.profit-and-loss', 'reports:read', z.object(range).refine(ordered, RANGE_ERROR),
  ['Section', 'Code', 'Account', 'Amount']);
/** POST /accounts/balance-sheet/exports: the assets, liabilities and equity, each with its total, then the profit not
 * yet closed. */
export const balanceSheetExport = exportContract('accounts.balance-sheet', 'reports:read', asAtFilter, ['Section', 'Code', 'Account', 'Amount']);
/** POST /accounts/ledger/exports: the opening balance, each line with the balance after it, then the closing balance. */
export const accountLedgerExport = exportContract('accounts.ledger', 'reports:read', accountRange, LEDGER_COLUMNS);
/** POST /accounts/party-ledger/exports: a party's ledger, as the account ledger's. */
export const partyLedgerExport = exportContract('accounts.party-ledger', 'reports:read', partyRange, LEDGER_COLUMNS);
/** POST /accounts/cash-book/exports: the cash or a bank book, as a ledger, each line with its entry's other side. */
export const cashBookExport = exportContract('accounts.cash-book', 'reports:read', accountRange,
  ['Date', 'Entry', 'Kind', 'Other side', 'Debit', 'Credit', 'Balance']);
/** POST /accounts/day-book/exports: each entry's lines, a row each, then the range's totals. */
export const dayBookExport = exportContract('accounts.day-book', 'reports:read', dates,
  ['Date', 'Entry', 'Kind', 'Account', 'Party', 'Debit', 'Credit']);
/** POST /accounts/ageing/exports: each party's balance by days past due, then the side's totals. */
export const ageingExport = exportContract('accounts.ageing', 'reports:read', ageingFilter,
  ['Party', 'Balance', 'Not due', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days', 'Not on a bill']);
// A bill's or a customer's cost and profit are costs (RAD-89): written as the mask without cost:read, as on the screen.
const EARNED_COST = { Cost: 'cost', Profit: 'cost' } as const;
/** POST /accounts/profit-by-bill/exports: each invoice and credit note's sales, cost and profit, then the totals. */
export const profitByBillExport = exportContract('accounts.profit-by-bill', 'reports:read', dates,
  ['Date', 'Document', 'Number', 'Customer', 'Sales', 'Cost', 'Profit'], EARNED_COST);
/** POST /accounts/profit-by-customer/exports: each customer's, then the totals. */
export const profitByCustomerExport = exportContract('accounts.profit-by-customer', 'reports:read', dates,
  ['Customer', 'Sales', 'Cost', 'Profit'], EARNED_COST);
