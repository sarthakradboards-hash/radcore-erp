// RadCore's side of a day (RAD-167; ADR-009 §14): the documents the GST return views and payments hold, and the
// balances the reports and the journal give.
import { accounts, accountsTx, journalEntries, journalLines, parties, payments } from '@radcore/db/accounts';
import { vBuyingDocumentRefs, vGstInwardLines, vGstOutwardLines, vStockDaily } from '@radcore/db/views';
import { addDays, dec } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { and, between, eq, inArray, isNotNull, lte, sum } from 'drizzle-orm';
import { addTo, figuresOfDocs, HEADS, type Doc, type Figure, type Group, type Side } from '../rules/reconcile.ts';
import { systemBalance } from './books.ts';
import { listMoneyAccountsNow } from './money-accounts.ts';
import { trialBalanceReport } from './reports.ts';

// How far around the day a document is looked for, so a wrong date shows as one.
const AROUND = 31;
const zero = () => dec('0');
const of = (s: string | null) => dec(s ?? '0');
const blank = () => ({ taxable: zero(), cgst: zero(), sgst: zero(), igst: zero(), cess: zero(), account: '' });
const amountOf = (d: Doc) => HEADS.reduce((s, h) => s.plus(d[h]), d.taxable);

/** Each document's party, from its own journal lines. */
async function partiesOf(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await accountsTx(ctx).select({ id: journalEntries.sourceId, name: parties.name }).from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id)).innerJoin(parties, eq(parties.id, journalLines.partyId))
    .where(inArray(journalEntries.sourceId, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Invoices and credit notes dated around the day; the day's cancelled invoices are only counted. */
async function sales(ctx: Ctx, from: string, to: string, date: string): Promise<{ docs: Doc[]; cancelled: number }> {
  const v = vGstOutwardLines;
  const rows = await accountsTx(ctx).select({ table: v.documentTable, id: v.documentId, number: v.documentNumber, status: v.status,
    date: v.documentDate, taxable: sum(v.taxable), cgst: sum(v.cgst), sgst: sum(v.sgst), igst: sum(v.igst), cess: sum(v.cess) })
    .from(v).where(between(v.documentDate, from, to)).groupBy(v.documentTable, v.documentId, v.documentNumber, v.status, v.documentDate);
  const live = rows.filter((r) => r.status !== 'cancelled');
  const who = await partiesOf(ctx, live.map((r) => r.id ?? ''));
  const docs = live.map((r): Doc => {
    const d: Doc = { ...blank(), group: r.table === 'invoices' ? 'sales' : 'sales_returns', numbers: [r.number ?? ''], date: r.date ?? '',
      party: who.get(r.id ?? '') ?? '', taxable: of(r.taxable), cgst: of(r.cgst), sgst: of(r.sgst), igst: of(r.igst), cess: of(r.cess), amount: zero() };
    return { ...d, amount: amountOf(d) };
  });
  return { docs, cancelled: rows.filter((r) => r.status === 'cancelled' && r.table === 'invoices' && r.date === date).length };
}

const INWARD: Record<string, Group> = { purchase_bills: 'purchases', expenses: 'expenses', supplier_returns: 'purchase_returns', supplier_credits: 'purchase_returns' };

/** Bills, expenses and returns by the day they count on: a cancel counts against its own day, as GSTR-3B reads it. */
async function buying(ctx: Ctx, from: string, to: string): Promise<Doc[]> {
  const v = vGstInwardLines;
  const rows = await accountsTx(ctx).select({ table: v.documentTable, id: v.documentId, date: v.documentDate, sign: v.sign,
    taxable: sum(v.taxable), cgst: sum(v.cgst), sgst: sum(v.sgst), igst: sum(v.igst) }).from(v).where(between(v.documentDate, from, to))
    .groupBy(v.documentTable, v.documentId, v.documentDate, v.sign);
  const ids = rows.map((r) => r.id ?? '');
  const tx = accountsTx(ctx);
  // The party from the document itself: an expense paid at once has none on its journal lines.
  const refs = new Map((ids.length === 0 ? [] : await tx.select({ id: vBuyingDocumentRefs.documentId, number: vBuyingDocumentRefs.number, party: parties.name })
    .from(vBuyingDocumentRefs).leftJoin(parties, eq(parties.id, vBuyingDocumentRefs.partyId))
    .where(inArray(vBuyingDocumentRefs.documentId, ids))).map((r) => [r.id, r]));
  const docs = new Map<string, Doc>();
  for (const r of rows) {
    const group = INWARD[r.table ?? ''] ?? 'purchases';
    // A return's lines carry sign -1; its figures are positive in the purchase-return totals.
    const sign = dec(String((r.sign ?? 1) * (group === 'purchase_returns' ? -1 : 1)));
    const k = `${r.id} ${r.date}`;
    const d = docs.get(k) ?? { ...blank(), group, numbers: [refs.get(r.id)?.number ?? ''], date: r.date ?? '', party: refs.get(r.id)?.party ?? '', amount: zero() };
    for (const h of ['taxable', 'cgst', 'sgst', 'igst'] as const) d[h] = d[h].plus(of(r[h]).times(sign));
    docs.set(k, { ...d, amount: amountOf(d) });
  }
  // Posted and cancelled the same day: nothing to match.
  return [...docs.values()].filter((d) => !d.taxable.isZero() || !d.amount.isZero());
}

/** Posted receipts, payments and refunds: what moved on their money account, in or out. */
async function money(ctx: Ctx, from: string, to: string): Promise<Doc[]> {
  const rows = await accountsTx(ctx).select({ number: payments.number, reference: payments.reference, date: payments.businessDate, party: parties.name,
    account: accounts.name, debit: journalLines.debit, credit: journalLines.credit }).from(payments)
    .innerJoin(journalLines, and(eq(journalLines.entryId, payments.postedEntryId), eq(journalLines.accountId, payments.accountId)))
    .innerJoin(accounts, eq(accounts.id, payments.accountId)).innerJoin(parties, eq(parties.id, payments.partyId))
    .where(and(eq(payments.status, 'posted'), between(payments.businessDate, from, to)));
  return rows.map((r): Doc => {
    const moneyIn = !of(r.debit).isZero();
    return { ...blank(), group: moneyIn ? 'receipts' : 'payments', numbers: [r.reference ?? '', r.number ?? ''].filter((n) => n !== ''),
      date: r.date, party: r.party, account: r.account, amount: moneyIn ? of(r.debit) : of(r.credit) };
  });
}

/** The figures that are balances as at the day, or not a document's total. `named` are the balances file's accounts. */
async function balances(ctx: Ctx, date: string, named: readonly string[], figures: Map<string, Figure>): Promise<void> {
  const tx = accountsTx(ctx);
  const [round] = await tx.select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.systemKey, 'round_off'), eq(journalEntries.sourceTable, 'invoices'), eq(journalLines.businessDate, date)));
  addTo(figures, 'round_off', '', of(round?.credit ?? null).minus(of(round?.debit ?? null)));

  for (const [figure, key] of [['receivable', 'debtors'], ['payable', 'creditors']] as const) {
    addTo(figures, figure, '', zero());
    for (const r of await tx.select({ name: parties.name, debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).innerJoin(parties, eq(parties.id, journalLines.partyId))
      .where(and(eq(accounts.systemKey, key), isNotNull(journalLines.partyId), lte(journalLines.businessDate, date))).groupBy(parties.id)) {
      const owed = figure === 'receivable' ? of(r.debit).minus(of(r.credit)) : of(r.credit).minus(of(r.debit));
      addTo(figures, figure, '', owed);
      addTo(figures, figure, r.name, owed);
    }
  }

  // Each money account with a balance, and each account the file names: cash, banks, TDS.
  const wanted = new Set([...(await listMoneyAccountsNow(ctx)).items.map((a) => a.name), ...named].map((n) => n.trim().toLowerCase()));
  for (const a of (await trialBalanceReport(ctx, { asAt: date })).accounts) {
    if (wanted.has(a.name.trim().toLowerCase())) addTo(figures, 'balance', a.name, dec(a.debit).minus(dec(a.credit)));
  }

  const stock = await systemBalance(ctx, 'stock', date);
  addTo(figures, 'stock.value', '', of(stock.debit).minus(of(stock.credit)));
  addTo(figures, 'stock.qty', '', zero());
  for (const r of await tx.select({ name: vStockDaily.name, qty: sum(vStockDaily.qty) }).from(vStockDaily).where(lte(vStockDaily.businessDate, date))
    .groupBy(vStockDaily.itemId, vStockDaily.name)) {
    addTo(figures, 'stock.qty', '', of(r.qty));
    addTo(figures, 'stock.qty', r.name ?? '', of(r.qty));
  }
}

export async function radcoreDay(ctx: Ctx, date: string, namedAccounts: readonly string[]): Promise<Side> {
  const [from, to] = [addDays(date, -AROUND), addDays(date, AROUND)];
  const sold = await sales(ctx, from, to, date);
  const docs = [...sold.docs, ...await buying(ctx, from, to), ...await money(ctx, from, to)];
  const figures = figuresOfDocs(docs, date);
  addTo(figures, 'sales.cancelled', '', dec(String(sold.cancelled)));
  await balances(ctx, date, namedAccounts, figures);
  return { docs, figures: [...figures.values()] };
}
