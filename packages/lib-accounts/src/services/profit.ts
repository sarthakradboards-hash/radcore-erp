// Profit by bill and by customer (M5-14, RAD-160; ADR-009 §13): from the journal alone, since cost of goods sold moves
// at the invoice (ADR-006 §4's table: the invoice's own entry is Dr Cost of Goods Sold for the delivered lines it bills).
// A bill's sales are its entries' Sales lines, its cost their Cost of Goods Sold lines; a credit note's are the other
// way round. Each entry is a row on its own date, as the P&L reads it: a cancelled bill's reversal is its own row, on
// the day it was cancelled. Every figure is an aggregate in the database; costs are cost(), masked by the output path.
import { accounts, accountsTx, after, journalEntries, journalLines, parties } from '@radcore/db/accounts';
import { vSalesDocumentRefs, vUnitSwapBills } from '@radcore/db/views';
import { dec, idString, roundMoney, type Decimal, type In, type Out } from '@radcore/lib-common';
import { cursorOf, pageRows, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, exists, gte, inArray, lte, or, sum, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { profitByBillContract, profitByCustomerContract } from '../contract-reports.ts';

const BILLS = ['invoices', 'credit_notes'] as const;
// A corrected serial's entry (D-068) is cost alone, shown against its invoice and that invoice's customer.
const SWAPS = 'unit_swaps';
const SOURCES = [...BILLS, SWAPS];
const billTable = z.enum(BILLS);
const ENTRY_KEY = z.object({ date: z.iso.date(), id: idString() });
const PARTY_KEY = z.object({ name: z.string().max(400), id: idString() });

type Figures = { sales: Decimal; cost: Decimal };
const none = (): Figures => ({ sales: dec('0'), cost: dec('0') });
const out = (f: Figures) => ({ sales: roundMoney(f.sales), cost: roundMoney(f.cost), profit: roundMoney(f.sales.minus(f.cost)) });

/** Sales (credits less debits) and Cost of Goods Sold (debits less credits) of the bills' lines `where` picks, by
 * `group`'s value ('' for none). */
async function figures(ctx: Ctx, where: SQL | undefined, group: 'entry' | 'party' | 'none',
  swapWhere?: SQL): Promise<Map<string, Figures>> {
  const at = new Map<string, Figures>();
  const rows = [...await grouped(ctx, group, where), ...group === 'party' ? await swapsByParty(ctx, swapWhere) : []];
  for (const r of rows) {
    const k = group === 'none' ? '' : String(r.group ?? '');
    const f = at.get(k) ?? none();
    const net = dec(r.credit ?? '0').minus(dec(r.debit ?? '0'));
    at.set(k, r.key === 'sales' ? { ...f, sales: f.sales.plus(net) } : { ...f, cost: f.cost.minus(net) });
  }
  return at;
}
/** One grouped read of the bills' Sales and Cost of Goods Sold lines, by account and `group` (an entry, a party, or none). */
function grouped(ctx: Ctx, group: 'entry' | 'party' | 'none', where: SQL | undefined) {
  const tx = accountsTx(ctx);
  // Each entry's customer: its Debtors line's party.
  const debtor = tx.select({ entryId: journalLines.entryId, partyId: journalLines.partyId }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).where(eq(accounts.systemKey, 'debtors')).as('debtor');
  const lines = tx.select({ key: accounts.systemKey, group: group === 'entry' ? journalLines.entryId : debtor.partyId,
    debit: sum(journalLines.debit), credit: sum(journalLines.credit) })
    .from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .leftJoin(debtor, eq(debtor.entryId, journalLines.entryId))
    // By party, a swap's lines are swapsByParty's.
    .where(and(inArray(journalEntries.sourceTable, group === 'party' ? [...BILLS] : SOURCES), inArray(accounts.systemKey, ['sales', 'cogs']), where));
  // The totals are grouped by party too, and added up above: a few rows a customer, never a bill's lines.
  return lines.groupBy(accounts.systemKey, group === 'entry' ? journalLines.entryId : debtor.partyId);
}
function swapsByParty(ctx: Ctx, where: SQL | undefined) {
  return accountsTx(ctx).select({ key: accounts.systemKey, group: vUnitSwapBills.partyId, debit: sum(journalLines.debit), credit: sum(journalLines.credit) })
    .from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .innerJoin(vUnitSwapBills, eq(vUnitSwapBills.swapId, journalEntries.sourceId))
    .where(and(eq(journalEntries.sourceTable, SWAPS), eq(accounts.systemKey, 'cogs'), where))
    .groupBy(accounts.systemKey, vUnitSwapBills.partyId);
}
const inRange = (from: string, to: string) => and(gte(journalEntries.businessDate, from), lte(journalEntries.businessDate, to));
/** What each serial correction dated in the range put into Cost of Goods Sold (D-105), for lib-sales' sales report. */
export async function swapCosts(ctx: Ctx, from: string, to: string): Promise<{ swapId: string; cost: string }[]> {
  const rows = await accountsTx(ctx).select({ swapId: journalEntries.sourceId, debit: sum(journalLines.debit), credit: sum(journalLines.credit) })
    .from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.sourceTable, SWAPS), eq(accounts.systemKey, 'cogs'), inRange(from, to)))
    .groupBy(journalEntries.sourceId);
  return rows.map((r) => ({ swapId: r.swapId, cost: dec(r.debit ?? '0').minus(dec(r.credit ?? '0')).toString() }));
}
const totalsOf = async (ctx: Ctx, from: string, to: string) =>
  out((await figures(ctx, inRange(from, to), 'none')).get('') ?? none());

/** GET /reports/profit-by-bill. */
export async function profitByBill(ctx: Ctx, { filter: { from, to }, after: cursor, limit }: In<typeof profitByBillContract>):
  Promise<Out<typeof profitByBillContract>> {
  const tx = accountsTx(ctx);
  const key = cursorOf(ENTRY_KEY, cursor);
  const rows = await tx.select({ id: journalEntries.id, date: journalEntries.businessDate, table: journalEntries.sourceTable, sourceId: journalEntries.sourceId })
    .from(journalEntries).where(and(inArray(journalEntries.sourceTable, SOURCES), inRange(from, to),
      after([journalEntries.businessDate, journalEntries.id], key && [key.date, key.id], 'asc')))
    .orderBy(asc(journalEntries.businessDate), asc(journalEntries.id)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (e) => ({ date: e.date, id: e.id }));
  const ids = page.map((e) => e.id);
  const byEntry = ids.length === 0 ? new Map<string, Figures>()
    : await figures(ctx, inArray(journalEntries.id, ids), 'entry');
  const customers = ids.length === 0 ? [] : await tx.select({ entryId: journalLines.entryId, partyId: parties.id, name: parties.name }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).innerJoin(parties, eq(parties.id, journalLines.partyId))
    .where(and(inArray(journalLines.entryId, ids), eq(accounts.systemKey, 'debtors')));
  const swapIds = page.filter((e) => e.table === SWAPS).map((e) => e.sourceId);
  const swaps = swapIds.length === 0 ? [] : await tx.select({ id: vUnitSwapBills.swapId, invoiceId: vUnitSwapBills.invoiceId,
    number: vUnitSwapBills.number, partyId: vUnitSwapBills.partyId, name: parties.name }).from(vUnitSwapBills)
    .innerJoin(parties, eq(parties.id, vUnitSwapBills.partyId)).where(inArray(vUnitSwapBills.swapId, swapIds));
  const sourceIds = [...new Set(page.map((e) => e.sourceId))];
  const numbers = sourceIds.length === 0 ? [] : await tx.select({ table: vSalesDocumentRefs.documentTable, id: vSalesDocumentRefs.documentId,
    number: vSalesDocumentRefs.number }).from(vSalesDocumentRefs).where(inArray(vSalesDocumentRefs.documentId, sourceIds));
  return {
    items: page.map((e) => {
      const swap = swaps.find((s) => s.id === e.sourceId);
      const who = customers.find((c) => c.entryId === e.id) ?? swap;
      const source = swap === undefined ? { table: billTable.parse(e.table), id: e.sourceId } : { table: 'invoices' as const, id: swap.invoiceId ?? '' };
      return { entryId: e.id, source, businessDate: e.date,
        number: swap === undefined ? numbers.find((n) => n.table === e.table && n.id === e.sourceId)?.number ?? null : swap.number,
        partyId: who?.partyId ?? null, partyName: who?.name ?? null, ...out(byEntry.get(e.id) ?? none()) };
    }),
    next,
    totals: await totalsOf(ctx, from, to),
  };
}

/** GET /reports/profit-by-customer. */
export async function profitByCustomer(ctx: Ctx, { filter: { from, to }, after: cursor, limit }: In<typeof profitByCustomerContract>):
  Promise<Out<typeof profitByCustomerContract>> {
  const tx = accountsTx(ctx);
  const key = cursorOf(PARTY_KEY, cursor);
  // The customers with a bill in the range, by name: each bill entry's Debtors line.
  // A swap counts its invoice's customer in too, who may have no bill in the range.
  const rows = await tx.select({ id: parties.id, name: parties.name }).from(parties).where(and(or(
    exists(tx.select({ id: journalLines.entryId }).from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(journalLines.partyId, parties.id), eq(accounts.systemKey, 'debtors'), inArray(journalEntries.sourceTable, [...BILLS]), inRange(from, to)))),
    exists(tx.select({ id: journalEntries.id }).from(journalEntries).innerJoin(vUnitSwapBills, eq(vUnitSwapBills.swapId, journalEntries.sourceId))
      .where(and(eq(vUnitSwapBills.partyId, parties.id), eq(journalEntries.sourceTable, SWAPS), inRange(from, to))))),
    after([parties.name, parties.id], key && [key.name, key.id], 'asc')))
    .orderBy(asc(parties.name), asc(parties.id)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (p) => ({ name: p.name, id: p.id }));
  const ids = page.map((p) => p.id);
  const byParty = ids.length === 0 ? new Map<string, Figures>()
    : await figures(ctx, and(inRange(from, to), inArray(journalLines.entryId,
      tx.select({ id: journalLines.entryId }).from(journalLines).where(inArray(journalLines.partyId, ids)))), 'party',
    // A swap's entry names no customer: the view does.
    and(inRange(from, to), inArray(vUnitSwapBills.partyId, ids)));
  return {
    items: page.map((p) => ({ partyId: p.id, name: p.name, ...out(byParty.get(p.id) ?? none()) })),
    next,
    totals: await totalsOf(ctx, from, to),
  };
}
