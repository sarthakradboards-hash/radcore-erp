// Step 5 of moving from Vyapar (M5-17, RAD-166; ADR-009 §14, RC-120): each unpaid invoice and purchase bill, and each
// party's money not yet applied, from one sheet once the account balances are committed. A row is an invoice's or a
// bill's line at one GST rate (its rows repeat the document's own cells), an advance, or one of the two totals Vyapar
// shows, which the documents must add up to (opening_totals_differ). A commit posts each document at once, dated the
// day before the cut-over, against Opening Balance Equity, and only its unpaid amount. The column names are this file's
// own layout; the masked samples (Gate 0) say whether a real export needs another spelling.
import { accountsTx, openingBillLines, openingBills, openingInvoiceLines, openingInvoices, openingPayments, openingReceipts, parties } from '@radcore/db/accounts';
import { vPurchaseBillNumbers } from '@radcore/db/views';
import { addDays, dec, financialYear, formatDate, roundMoney, stateCodeString, sum } from '@radcore/lib-common';
import { amountCell, AppError, dateCell, holdSeries, importCommitted, importOf, insertOne, type Ctx, type ImportRow, type RowError } from '@radcore/lib-platform';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { vyaparOpenDocumentsContract } from '../contract-vyapar.ts';
import { CUT_OVER_DATE } from './cut-over.ts';
import { holdPeriod, JOURNAL_SERIES, postEntry } from './journal.ts';
import { refuseIfOpeningClosed } from './opening-close.ts';
import { optional } from './vyapar-parties.ts';

const paise = amountCell().refine((v) => /^-?[0-9]+(\.[0-9]{1,2})?$/.test(v), 'Write the amount to the paise, such as 2500.50');
const TYPES = ['invoice', 'bill', 'advance received', 'advance paid', 'debtors total', 'creditors total'] as const;

const Row = z.object({
  'Type': z.string().trim().toLowerCase().pipe(z.enum(TYPES, { error: 'Write Invoice, Bill, Advance received, Advance paid, Debtors total or Creditors total' })),
  'Party': z.string().trim().max(200),
  'Number': z.string().trim().max(40),
  'Date': optional(dateCell()),
  'Due Date': optional(dateCell()),
  'Place of Supply': optional(stateCodeString().or(z.literal('96'))),
  'GST Rate': optional(amountCell().refine((v) => /^[0-9]{1,3}(\.[0-9]{1,6})?$/.test(v) && Number(v) <= 100, 'Write the rate, such as 18')),
  'Taxable': optional(paise),
  'Tax': optional(paise),
  'Unpaid': optional(paise),
});
type Sheet = z.output<typeof Row>;
type Column = keyof Sheet;

const charge = (t: Sheet['Type']) => t === 'invoice' || t === 'bill';
const NEEDS: Record<Sheet['Type'], readonly Column[]> = {
  'invoice': ['Party', 'Number', 'Date', 'Due Date', 'Place of Supply', 'GST Rate', 'Taxable', 'Tax', 'Unpaid'],
  'bill': ['Party', 'Number', 'Date', 'Due Date', 'Place of Supply', 'GST Rate', 'Taxable', 'Tax', 'Unpaid'],
  'advance received': ['Party', 'Number', 'Date', 'Unpaid'],
  'advance paid': ['Party', 'Number', 'Date', 'Unpaid'],
  'debtors total': ['Unpaid'],
  'creditors total': ['Unpaid'],
};
const HEADER = ['Party', 'Number', 'Date', 'Due Date', 'Place of Supply', 'Unpaid'] as const;

/** The sheet's documents: an invoice's or bill's rows together by party, number and financial year, each advance on its own. */
function documentsOf(rows: readonly ImportRow<Sheet>[]) {
  const keyed = rows.filter((r) => !r.value['Type'].endsWith('total'));
  return [...Map.groupBy(keyed, ({ row, value: v }) => (charge(v['Type'])
    ? [v['Type'], v['Party'], financialYear(v['Date'] ?? '').label, v['Number'].toUpperCase()].join('\n') : String(row))).values()]
    .map((lines) => ({ row: lines[0]?.row ?? 0, v: lines[0]?.value as Sheet, lines }));
}

/** The named parties, each with what it is; a name two parties share names neither. */
export async function partiesNamed(ctx: Ctx, names: string[]) {
  const found = names.length === 0 ? [] : await accountsTx(ctx).select({ id: parties.id, name: parties.name, customer: parties.customer, dealer: parties.dealer,
    franchisee: parties.franchisee, supplier: parties.supplier, pan: parties.pan }).from(parties).where(and(inArray(parties.name, names), isNull(parties.systemKey)));
  return Map.groupBy(found, (p) => p.name);
}

/** Whether an opening bill holds this supplier's bill number for the year of the supplier's date, so a purchase bill
 * can't use it again (the architect on RAD-166; ADR-008 §7's rule across both tables). */
export async function onOpeningBill(ctx: Ctx, partyId: string, date: string, number: string): Promise<boolean> {
  const [row] = await accountsTx(ctx).select({ id: openingBills.id }).from(openingBills).where(and(eq(openingBills.partyId, partyId),
    eq(openingBills.documentFy, financialYear(date).start), eq(openingBills.numberKey, number.trim().toUpperCase()))).limit(1);
  return row !== undefined;
}

/** The rows of the sheet's bills already entered as purchase bills, drafts included. */
async function enteredAsBills(ctx: Ctx, docs: ReturnType<typeof documentsOf>, named: Awaited<ReturnType<typeof partiesNamed>>): Promise<Set<number>> {
  const bills = docs.filter((d) => d.v['Type'] === 'bill').map((d) => ({ row: d.row, partyId: named.get(d.v['Party'])?.[0]?.id,
    key: d.v['Number'].toUpperCase(), date: d.v['Date'] }));
  const ids = bills.flatMap((b) => (b.partyId === undefined ? [] : [b.partyId]));
  if (ids.length === 0) return new Set();
  const v = vPurchaseBillNumbers;
  const taken = await accountsTx(ctx).select({ partyId: v.partyId, fy: v.supplierInvoiceFy, key: v.supplierInvoiceKey }).from(v)
    // By supplier and year first, as ux_purchase_bills_supplier_invoice is keyed.
    .where(and(inArray(v.partyId, ids), inArray(v.supplierInvoiceFy, bills.flatMap((b) => (b.date === null ? [] : [financialYear(b.date).start]))),
      inArray(v.supplierInvoiceKey, bills.map((b) => b.key))));
  const held = new Set(taken.map((t) => [t.partyId, t.fy, t.key].join('\n')));
  return new Set(bills.filter((b) => b.date !== null && held.has([b.partyId, financialYear(b.date).start, b.key].join('\n'))).map((b) => b.row));
}

/** The day before the cut-over, which every opening entry is dated. */
function openingDay(ctx: Ctx): string {
  const cutOver = ctx.settings.get(CUT_OVER_DATE);
  // open() has refused it already.
  return addDays(cutOver ?? '', -1);
}

async function check(ctx: Ctx, rows: readonly ImportRow<Sheet>[]): Promise<RowError[]> {
  const out: RowError[] = [];
  const bad = (row: number, column: Column, message: string) => out.push({ row, column, message });
  for (const { row, value: v } of rows) {
    for (const c of NEEDS[v['Type']]) if (v[c] === null || v[c] === '') bad(row, c, `Write the ${c}`);
    if (!v['Type'].endsWith('total') && v['Unpaid'] !== null && !dec(v['Unpaid']).gt(0)) bad(row, 'Unpaid', 'Write an amount above nothing');
    for (const c of ['Taxable', 'Tax'] as const) if (v[c]?.startsWith('-') === true) bad(row, c, 'Write an amount not below nothing');
  }
  if (out.length > 0) return out;
  const docs = documentsOf(rows);
  const named = await partiesNamed(ctx, docs.map((d) => d.v['Party']));
  const day = openingDay(ctx);
  const entered = await enteredAsBills(ctx, docs, named);
  const numbers = new Set<string>();
  for (const { row, v, lines } of docs) {
    const matches = named.get(v['Party']) ?? [];
    const p = matches[0];
    const buys = p !== undefined && (p.customer || p.dealer || p.franchisee);
    const wanted = v['Type'] === 'invoice' || v['Type'] === 'advance received' ? buys : p?.supplier === true;
    if (matches.length !== 1) bad(row, 'Party', matches.length === 0 ? 'There’s no party with this name: import the parties first' : 'Two parties have this name');
    else if (!wanted) bad(row, 'Party', v['Type'] === 'invoice' || v['Type'] === 'advance received' ? 'This party isn’t a customer' : 'This party isn’t a supplier');
    const date = v['Date'] ?? '';
    if (date > day) bad(row, 'Date', `Write a date before the cut-over (on or before ${formatDate(day)})`);
    if (!charge(v['Type'])) continue;
    if ((v['Due Date'] ?? '') < date) bad(row, 'Due Date', 'The due date isn’t before the date');
    // ADR-008 §7's check: an invoice's number once a year, a supplier's bill number once a year for that supplier.
    const key = [v['Type'], v['Type'] === 'bill' ? v['Party'] : '', financialYear(date).label, v['Number'].toUpperCase()].join('\n');
    if (numbers.has(key)) bad(row, 'Number', 'This number is on another document of the same year');
    numbers.add(key);
    if (entered.has(row)) bad(row, 'Number', 'This bill is already entered as a purchase bill: cancel it, or delete it if it’s a draft, then import again');
    const rates = new Set<string>();
    for (const l of lines) {
      for (const c of HEADER) if (l.value[c] !== v[c]) bad(l.row, c, `Write the same ${c} on each of this document’s rows`);
      const rate = dec(l.value['GST Rate'] ?? '0').toString();
      if (rates.has(rate)) bad(l.row, 'GST Rate', 'Give each rate one row');
      rates.add(rate);
    }
    const billed = sum(lines.flatMap((l) => [l.value['Taxable'] ?? '0', l.value['Tax'] ?? '0']));
    // Both Vyapar and we round a document's total to the rupee (GL-136).
    if (dec(v['Unpaid'] ?? '0').gt(billed) && dec(v['Unpaid'] ?? '0').gt(billed.toDecimalPlaces(0))) bad(row, 'Unpaid', `More than the ${roundMoney(billed)} billed`);
  }
  return out.length > 0 ? out : totals(rows);
}

/** The documents add up to what Vyapar shows as owed to and by us: open documents less unapplied money (ADR-009 §14). */
function totals(rows: readonly ImportRow<Sheet>[]): RowError[] {
  const total = (...types: Sheet['Type'][]) => sum(documentsOf(rows).filter((d) => types.includes(d.v['Type'])).map((d) => d.v['Unpaid'] ?? '0'));
  const sides = [['debtors total', total('invoice').minus(total('advance received'))], ['creditors total', total('bill').minus(total('advance paid'))]] as const;
  return sides.flatMap(([type, sumOf]) => {
    const stated = rows.filter((r) => r.value['Type'] === type);
    const [only] = stated;
    if (only === undefined || stated.length > 1) return [{ row: stated[1]?.row ?? 0, column: 'Type', message: `Give the ${type} one row` }];
    return dec(only.value['Unpaid'] ?? '0').eq(sumOf) ? []
      : [{ row: only.row, column: 'Unpaid', message: `The totals differ: the documents here add up to ${roundMoney(sumOf)}` }];
  });
}

const TABLES = {
  'invoice': { doc: openingInvoices, lines: openingInvoiceLines, table: 'opening_invoices', account: 'debtors', debit: true },
  'bill': { doc: openingBills, lines: openingBillLines, table: 'opening_bills', account: 'creditors', debit: false },
  'advance received': { doc: openingReceipts, lines: undefined, table: 'opening_receipts', account: 'debtors', debit: false },
  'advance paid': { doc: openingPayments, lines: undefined, table: 'opening_payments', account: 'creditors', debit: true },
} as const;

async function write(ctx: Ctx, rows: readonly ImportRow<Sheet>[]): Promise<void> {
  const day = openingDay(ctx);
  const docs = documentsOf(rows);
  const named = await partiesNamed(ctx, docs.map((d) => d.v['Party']));
  const tx = accountsTx(ctx);
  // ADR-006 §1: the period (open() took it), then the journal's turn once for the whole sheet.
  await holdSeries(ctx, [JOURNAL_SERIES]);
  // Asked again under the turn a bill's posting takes: the job's one retry then lists the row (no index spans both).
  if ((await enteredAsBills(ctx, docs, named)).size > 0) throw new Error('a purchase bill took an opening bill’s number during the import');
  for (const { v, lines } of docs) {
    const t = TABLES[v['Type'] as keyof typeof TABLES];
    const partyId = named.get(v['Party'])?.[0]?.id ?? '';
    const amount = roundMoney(v['Unpaid'] ?? '0');
    const head = { partyId, businessDate: day, number: v['Number'], documentDate: v['Date'] ?? day, total: amount };
    // The receipts' and payments' tables have no charge columns, and drizzle writes only a table's own.
    const doc = t.doc as typeof openingInvoices;
    const { id } = await insertOne(tx.insert(doc).values({ ...head, dueDate: v['Due Date'] ?? day, placeOfSupply: v['Place of Supply'] ?? '' }).returning({ id: doc.id }));
    if (t.lines !== undefined) {
      await tx.insert(t.lines).values(lines.map((l, n) => ({ documentId: id, lineNo: n + 1, gstRate: l.value['GST Rate'] ?? '0',
        taxable: roundMoney(l.value['Taxable'] ?? '0'), tax: roundMoney(l.value['Tax'] ?? '0') })));
    }
    const equity = { account: { system: 'opening_equity' }, ...(t.debit ? { credit: amount } : { debit: amount }) };
    const entry = await postEntry(ctx, { kind: 'opening', businessDate: day, source: { table: t.table, id },
      lines: [{ account: { system: t.account }, partyId, ...(t.debit ? { debit: amount } : { credit: amount }) }, equity] });
    await tx.update(doc).set({ postedEntryId: entry.id }).where(eq(t.doc.id, id));
  }
}

/** The open documents' step, for the API's routes and the worker's import job. */
export const vyaparOpenDocuments = importOf(vyaparOpenDocumentsContract, Row, {
  after: 'accounts.vyapar-opening-balances', once: true, check, write,
  open: async (ctx) => {
    refuseIfOpeningClosed(ctx);
    // Once only, so another file is refused at its check, before anyone is told its rows are ready.
    if (await importCommitted(ctx, vyaparOpenDocumentsContract.step)) {
      throw new AppError('import_committed', 'The open documents are imported already. This can be done only once');
    }
    if (ctx.settings.get(CUT_OVER_DATE) === null) throw new AppError('cut_over_not_set', 'Set the cut-over date in Settings first');
    await holdPeriod(ctx, openingDay(ctx));
  },
});
