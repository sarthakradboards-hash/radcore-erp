// The accounts statements' exports (M5-14, RAD-160; ADR-009 §13): each one's rows, a page at a time, from the report's
// own service, so a file shows what its screen shows. The export job runs them in one REPEATABLE READ snapshot, as the
// person who started it (ADR-001 §8b). Ledgers and books start with the opening balance and end with the closing one,
// and statements end with their totals.
// shortcut: an entry's kind is written as its code (payment_in); the screen's words live in the web's messages. Move
// the labels to lib-common if an accountant asks for them in the file.
import { exportOf, type Ctx, type ExportRow, type ModuleExport } from '@radcore/lib-platform';
import {
  accountLedgerExport, ageingExport, balanceSheetExport, cashBookExport, dayBookExport, partyLedgerExport, profitAndLossExport, profitByBillExport,
  profitByCustomerExport, trialBalanceExport,
} from '../contract-reports.ts';
import { ageing } from './ageing.ts';
import { accountLedger, cashBook, dayBook, partyLedger } from './ledgers.ts';
import { partyNames as namesOf } from './parties.ts';
import { profitByBill, profitByCustomer } from './profit.ts';
import { balanceSheet, profitAndLoss, trialBalanceReport } from './reports.ts';

type Page = { after?: string; limit: number };
const whole = (items: readonly ExportRow[]) => ({ items, next: null });

/** The parties' names by id, for a page's lines. */
const partyNames = (ctx: Ctx, ids: readonly (string | null)[]) => namesOf(ctx, [...new Set(ids.filter((id): id is string => id !== null))]);

const trialBalanceRows = async (ctx: Ctx, filter: { asAt?: string | undefined }) => {
  const tb = await trialBalanceReport(ctx, filter);
  return whole([...tb.accounts.map((a) => ({ Code: a.code, Account: a.name, Type: a.type, Debit: a.debit, Credit: a.credit })),
    { Code: null, Account: 'Total', Type: null, Debit: tb.totals.debit, Credit: tb.totals.credit }]);
};

type Line = { code: string | null; name: string; amount: string };
const section = (name: string, lines: readonly Line[], total: string): ExportRow[] => [
  ...lines.map((l) => ({ Section: name, Code: l.code, Account: l.name, Amount: l.amount })),
  { Section: name, Code: null, Account: `Total ${name.toLowerCase()}`, Amount: total },
];

const profitAndLossRows = async (ctx: Ctx, filter: { from: string; to: string }) => {
  const pl = await profitAndLoss(ctx, filter);
  return whole([...section('Income', pl.income, pl.totals.income), ...section('Expenses', pl.expenses, pl.totals.expenses),
    { Section: 'Profit', Code: null, Account: 'Profit', Amount: pl.totals.profit }]);
};

const balanceSheetRows = async (ctx: Ctx, filter: { asAt?: string | undefined }) => {
  const bs = await balanceSheet(ctx, filter);
  return whole([...section('Assets', bs.assets, bs.totals.assets), ...section('Liabilities', bs.liabilities, bs.totals.liabilities),
    ...section('Equity', bs.equity, bs.totals.equity),
    { Section: 'Equity', Code: null, Account: 'Profit not yet closed', Amount: bs.totals.profitNotClosed }]);
};

type Ledger = { opening: string; closing: string; next: string | null; totals: { debit: string; credit: string } };
/** A ledger's rows with the opening balance before its first page's lines and the closing one after its last's; `blank`
 * is a row of its columns, in order. */
function withEdges(l: Ledger, rows: ExportRow[], blank: ExportRow, from: string, to: string, page: Page) {
  const edge = (date: string, entry: string, balance: string, debit: string | null, credit: string | null): ExportRow =>
    ({ ...blank, Date: date, Entry: entry, Debit: debit, Credit: credit, Balance: balance });
  if (page.after === undefined) rows.unshift(edge(from, 'Opening balance', l.opening, null, null));
  if (l.next === null) rows.push(edge(to, 'Closing balance', l.closing, l.totals.debit, l.totals.credit));
  return { items: rows, next: l.next };
}

/** A ledger's page as rows. */
async function ledgerRows(ctx: Ctx, from: string, to: string, page: Page, read: (p: Page) => ReturnType<typeof accountLedger>) {
  const l = await read(page);
  const names = await partyNames(ctx, l.items.map((i) => i.partyId));
  return withEdges(l, l.items.map((i) => ({ Date: i.businessDate, Entry: i.entryNumber, Kind: i.kind, Account: i.accountName,
    Party: i.partyId === null ? null : names.get(i.partyId) ?? null, Debit: i.debit, Credit: i.credit, Balance: i.balance })),
  { Date: null, Entry: null, Kind: null, Account: null, Party: null, Debit: null, Credit: null, Balance: null }, from, to, page);
}

const accountLedgerRows = (ctx: Ctx, filter: { accountId: string; from: string; to: string }, page: Page) =>
  ledgerRows(ctx, filter.from, filter.to, page, (p) => accountLedger(ctx, { filter, ...p }));
const partyLedgerRows = (ctx: Ctx, filter: { partyId: string; from: string; to: string }, page: Page) =>
  ledgerRows(ctx, filter.from, filter.to, page, (p) => partyLedger(ctx, { filter, ...p }));

const cashBookRows = async (ctx: Ctx, filter: { accountId: string; from: string; to: string }, page: Page) => {
  const b = await cashBook(ctx, { filter, ...page });
  return withEdges(b, b.items.map((i) => ({ Date: i.businessDate, Entry: i.entryNumber, Kind: i.kind, 'Other side': i.otherSide,
    Debit: i.debit, Credit: i.credit, Balance: i.balance })),
  { Date: null, Entry: null, Kind: null, 'Other side': null, Debit: null, Credit: null, Balance: null }, filter.from, filter.to, page);
};

const dayBookRows = async (ctx: Ctx, filter: { from: string; to: string }, page: Page) => {
  const d = await dayBook(ctx, { filter, ...page });
  const names = await partyNames(ctx, d.items.flatMap((e) => e.lines.map((l) => l.partyId)));
  const rows: ExportRow[] = d.items.flatMap((e) => e.lines.map((l) => ({ Date: e.businessDate, Entry: e.entryNumber, Kind: e.kind,
    Account: l.accountName, Party: l.partyId === null ? null : names.get(l.partyId) ?? null, Debit: l.debit, Credit: l.credit })));
  if (d.next === null) rows.push({ Date: null, Entry: 'Total', Kind: null, Account: null, Party: null, Debit: d.totals.debit, Credit: d.totals.credit });
  return { items: rows, next: d.next };
};

type Aged = { balance: string; notDue: string; days1to30: string; days31to60: string; days61to90: string; over90: string; notOnABill: string };
const agedRow = (party: string, a: Aged): ExportRow => ({ Party: party, Balance: a.balance, 'Not due': a.notDue, '1-30 days': a.days1to30,
  '31-60 days': a.days31to60, '61-90 days': a.days61to90, 'Over 90 days': a.over90, 'Not on a bill': a.notOnABill });

const ageingRows = async (ctx: Ctx, filter: { side: 'receivable' | 'payable'; on?: string | undefined }, page: Page) => {
  const a = await ageing(ctx, { filter, ...page });
  const rows = a.items.map((p) => agedRow(p.name, p));
  if (a.next === null) rows.push(agedRow('Total', a.totals));
  return { items: rows, next: a.next };
};

// The cost and profit are the reports' own figures; the export engine masks them without cost:read (EARNED_COST).
type Earned = { sales: string; cost: string | { masked: string }; profit: string | { masked: string } };
const earned = (e: Earned) => ({ Sales: e.sales, Cost: typeof e.cost === 'string' ? e.cost : null,
  Profit: typeof e.profit === 'string' ? e.profit : null });
const DOCUMENT = { invoices: 'Invoice', credit_notes: 'Credit note' } as const;

const profitByBillRows = async (ctx: Ctx, filter: { from: string; to: string }, page: Page) => {
  const p = await profitByBill(ctx, { filter, ...page });
  const rows: ExportRow[] = p.items.map((b) => ({ Date: b.businessDate, Document: DOCUMENT[b.source.table], Number: b.number,
    Customer: b.partyName, ...earned(b) }));
  if (p.next === null) rows.push({ Date: null, Document: 'Total', Number: null, Customer: null, ...earned(p.totals) });
  return { items: rows, next: p.next };
};

const profitByCustomerRows = async (ctx: Ctx, filter: { from: string; to: string }, page: Page) => {
  const p = await profitByCustomer(ctx, { filter, ...page });
  const rows: ExportRow[] = p.items.map((c) => ({ Customer: c.name, ...earned(c) }));
  if (p.next === null) rows.push({ Customer: 'Total', ...earned(p.totals) });
  return { items: rows, next: p.next };
};

/** The accounts reports' exports, for the API's `...defineExport(reportExports)` and the worker's export job. */
export const reportExports: readonly ModuleExport[] = [
  exportOf(trialBalanceExport, trialBalanceRows),
  exportOf(profitAndLossExport, profitAndLossRows),
  exportOf(balanceSheetExport, balanceSheetRows),
  exportOf(accountLedgerExport, accountLedgerRows),
  exportOf(partyLedgerExport, partyLedgerRows),
  exportOf(cashBookExport, cashBookRows),
  exportOf(dayBookExport, dayBookRows),
  exportOf(ageingExport, ageingRows),
  exportOf(profitByBillExport, profitByBillRows),
  exportOf(profitByCustomerExport, profitByCustomerRows),
];
