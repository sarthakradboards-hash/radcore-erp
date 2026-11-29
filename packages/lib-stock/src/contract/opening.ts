// Opening balances (M5-16, RAD-162; ADR-009 §14), re-exported by ../contract.ts: step 3 of moving from Vyapar, the
// opening stock, and the opening-balances documents it makes, each posted only when a second person approves it
// (RC-038, GL-056). Values are costs, masked without cost:read (RAD-89). Like every contract file it imports only zod,
// lib-common and other libraries' contract entries (D5).
import { cost, dateString, defineContract, idString, listInput, listOf, momentString, moneyString, principalOut, quantityString } from '@radcore/lib-common';
import { approvalContracts, importContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;

/** What stops an opening step starting, a dry run or a commit: the opening import closed, no cut-over date yet, or this
 * step's opening already waiting for approval or approved. */
export const OPENING_START_ERRORS = ['opening_closed', 'cut_over_not_set', 'opening_pending', 'opening_posted'] as const;

/** Step 3, opening stock: POST /imports/stock/vyapar-opening-stock and GET /imports/stock/vyapar-opening-stock/:id,
 * after the items. A commit makes an opening-balances document and asks for its approval; nothing posts until then. */
export const vyaparOpeningStockContract = importContract('stock.vyapar-opening-stock', 'migration:write', OPENING_START_ERRORS);

/** Step 4, account balances: POST /imports/accounts/vyapar-opening-balances and GET …/:id, after the opening stock. Cash,
 * each bank, loans, capital and the GST credit brought forward by head, each account's debit or credit as Vyapar closed
 * it; Opening Balance Equity takes the difference. Its document is the opening stock's kind of document, so it's
 * lib-stock's code under the accounts path the screens agreed. */
export const vyaparOpeningBalancesContract = importContract('accounts.vyapar-opening-balances', 'migration:write', OPENING_START_ERRORS);

const kind = z.enum(['stock', 'balances']);
const status = z.enum(['draft', 'posted', 'rejected']);
const header = z.object({
  id: idString(), kind, status, number: z.string().nullable(), businessDate: dateString(), lines: z.number().int().nonnegative(),
  // Opening stock's total value (a cost); account balances' debits, credits and what Opening Balance Equity takes (a
  // credit above zero), each null on the other kind.
  totals: z.object({ value: cost(moneyString()).nullable(), debit: moneyString().nullable(), credit: moneyString().nullable(),
    equity: moneyString({ signed: true }).nullable() }),
  committedBy: principalOut, committedAt: momentString(), decidedBy: principalOut.nullable(), decidedAt: momentString().nullable(),
  reason: z.string().nullable(),
});

/** GET /opening-balances (reports:read): the opening documents, newest first, a page at a time, of one kind or both;
 * with the cut-over date (null until it's set) and the day the import was closed (null while open), which the screens
 * can't read from settings. */
export const listOpeningBalances = defineContract({
  method: 'GET', path: '/opening-balances', auth: 'session', perm: 'reports:read', tx: read,
  input: listInput(z.object({ kind: kind.optional() })),
  output: listOf(header).extend({ cutOverDate: dateString().nullable(), closedOn: dateString().nullable() }),
});

/** GET /opening-balances/:id (reports:read): one document's header, its line count and its total. */
export const getOpeningBalance = defineContract({
  method: 'GET', path: '/opening-balances/:id', auth: 'session', perm: 'reports:read', tx: read,
  input: z.object({ id: idString() }), output: header,
});

/** GET /opening-balances/:id/lines (reports:read): its lines in file order, a page at a time, each with its item's and
 * place's names, and a serialised item's units. */
export const listOpeningBalanceLines = defineContract({
  method: 'GET', path: '/opening-balances/:id/lines', auth: 'session', perm: 'reports:read', tx: read,
  input: listInput(z.object({})).extend({ id: idString() }),
  output: listOf(z.object({
    lineNo: z.number().int().positive(), itemId: idString(), sku: z.string(), itemName: z.string(), locationId: idString(),
    placeCode: z.string(), placeName: z.string(), qty: quantityString(), value: cost(moneyString()),
    units: z.array(z.object({ serialNo: z.string(), chassisNo: z.string().nullable() })),
  })),
});

/** GET /opening-balances/:id/accounts (reports:read): an account-balances document's lines in file order, a page at a
 * time, each with its account's code and name. */
export const listOpeningBalanceAccounts = defineContract({
  method: 'GET', path: '/opening-balances/:id/accounts', auth: 'session', perm: 'reports:read', tx: read,
  input: listInput(z.object({})).extend({ id: idString() }),
  output: listOf(z.object({
    lineNo: z.number().int().positive(), accountId: idString(), code: z.string().nullable(), name: z.string(), debit: moneyString(), credit: moneyString(),
  })),
});

/**
 * The opening balances' approval routes (RAD-38), under migration:approve (a second factor): approving posts the
 * document, so it's refused to its maker (own_request) and to anyone who sees its values only as masks (cost_hidden);
 * opening_changed when what its lines name changed since the import (an item switched off, a place gone, a serial
 * taken), and the posting's own refusals.
 */
export const openingBalancesApproval = approvalContracts('opening-balances', 'migration:approve', ['cost_hidden', 'opening_changed', 'wrong_status',
  'year_not_open', 'period_locked', 'month_filed', 'account_inactive', 'series_full', 'units_mismatch', 'serial_twice', 'not_serialised', 'unit_held']);
