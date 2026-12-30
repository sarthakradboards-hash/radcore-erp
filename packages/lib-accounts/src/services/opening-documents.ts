// The screens' reads of Vyapar's open documents (M5-17, RAD-166): one list over the four tables (v_opening_documents),
// each with what has been settled on it.
import { accountsTx, creditApplications, openingBillLines, openingInvoiceLines, openingInvoices, parties, payments } from '@radcore/db/accounts';
import { vOpeningCredited, vOpeningDocuments as v } from '@radcore/db/views';
import { dateString, dec, roundMoney, sum, type In, type Money, type Out } from '@radcore/lib-common';
import { cursorOf, found, pageRows, rowOf, type Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, gt, inArray, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import type { getOpeningDocument, listOpeningDocuments } from '../contract.ts';
import { paidOf } from './allocations.ts';

const columns = { table: v.documentTable, id: v.documentId, type: v.type, partyId: v.partyId, partyName: parties.name, number: v.number,
  date: v.documentDate, dueDate: v.dueDate, placeOfSupply: v.placeOfSupply, amount: v.amount };
const read = (ctx: Ctx) => accountsTx(ctx).select(columns).from(v).innerJoin(parties, eq(parties.id, v.partyId));
type Read = Awaited<ReturnType<typeof read>>[number];

/** What's been paid on each invoice or bill, or applied and refunded from each receipt or payment. */
async function settledOf(ctx: Ctx, rows: readonly Read[]): Promise<(table: string, id: string) => Money> {
  const tx = accountsTx(ctx);
  const out = new Map<string, Money>();
  for (const [table, docs] of Map.groupBy(rows, (r) => r.table ?? '')) {
    const ids = docs.map((d) => d.id ?? '');
    if (table === 'opening_invoices' || table === 'opening_bills') {
      for (const [id, p] of await paidOf(ctx, table, ids)) out.set(`${table}:${id}`, p.paid);
      continue;
    }
    const applied = await tx.select({ id: creditApplications.creditId, direction: creditApplications.direction, amount: creditApplications.amount })
      .from(creditApplications).where(and(eq(creditApplications.creditTable, table), inArray(creditApplications.creditId, ids)));
    const refunds = await tx.select({ id: payments.creditId, amount: payments.amount }).from(payments)
      .where(and(eq(payments.creditTable, table), inArray(payments.creditId, ids), eq(payments.status, 'posted')));
    for (const id of ids) {
      out.set(`${table}:${id}`, roundMoney(sum([...applied.filter((a) => a.id === id).map((a) => (a.direction === 'apply' ? a.amount : dec(a.amount).neg())),
        ...refunds.filter((r) => r.id === id).map((r) => r.amount)])));
    }
  }
  return (table, id) => out.get(`${table}:${id}`) ?? roundMoney('0');
}

const hides = (ctx: Ctx, type: string | null) => type === 'bill' && !ctx.can('cost:read');
const shape = (ctx: Ctx, r: Read, settled: (table: string, id: string) => Money) => {
  const seen = <T>(v: T) => (hides(ctx, r.type) ? null : v);
  const paid = settled(r.table ?? '', r.id ?? '');
  return { id: r.id ?? '', type: z.enum(['invoice', 'bill', 'receipt', 'payment']).parse(r.type), partyId: r.partyId ?? '', partyName: r.partyName,
    number: r.number ?? '', date: r.date ?? '', dueDate: r.dueDate, amount: seen(roundMoney(r.amount ?? '0')), settled: seen(paid),
    open: seen(roundMoney(dec(r.amount ?? '0').minus(paid))) };
};

// Newest first by Vyapar's date, a day's documents by number; the cursor holds all three the order goes by.
const PAGE_KEY = z.object({ date: dateString(), number: z.string(), id: z.uuid() });
export async function openingDocumentsPage(ctx: Ctx, { filter, after, limit }: In<typeof listOpeningDocuments>): Promise<Out<typeof listOpeningDocuments>> {
  const key = cursorOf(PAGE_KEY, after);
  const rows = await read(ctx).where(and(filter.type === undefined ? undefined : eq(v.type, filter.type),
    filter.partyId === undefined ? undefined : eq(v.partyId, filter.partyId),
    key === undefined ? undefined : or(lt(v.documentDate, key.date), and(eq(v.documentDate, key.date),
      or(gt(v.number, key.number), and(eq(v.number, key.number), gt(v.documentId, key.id)))))))
    .orderBy(desc(v.documentDate), asc(v.number), asc(v.documentId)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (r) => ({ date: r.date ?? '', number: r.number ?? '', id: r.id ?? '' }));
  const settled = await settledOf(ctx, page);
  return { items: page.map((r) => shape(ctx, r, settled)), next };
}

export async function openingDocumentById(ctx: Ctx, { type, id }: In<typeof getOpeningDocument>): Promise<Out<typeof getOpeningDocument>> {
  const row = await found(read(ctx).where(and(eq(v.type, type), eq(v.documentId, id))).limit(1), 'There’s no such opening document');
  const lines = type === 'invoice' ? openingInvoiceLines : type === 'bill' ? openingBillLines : undefined;
  const rows = lines === undefined ? [] : await accountsTx(ctx).select({ id: lines.id, gstRate: lines.gstRate, taxable: lines.taxable, tax: lines.tax })
    .from(lines).where(eq(lines.documentId, id)).orderBy(asc(lines.lineNo));
  // What posted credit notes have taken off each of an invoice's lines; a bill takes none.
  const credited = new Map(type !== 'invoice' || rows.length === 0 ? [] : (await accountsTx(ctx).select().from(vOpeningCredited)
    .where(inArray(vOpeningCredited.lineId, rows.map((l) => l.id)))).map((c) => [c.lineId, c]));
  const money = (value: Money) => (hides(ctx, type) ? null : value);
  const leftOf = (all: string, off: string | null | undefined) => roundMoney(dec(all).minus(dec(off ?? '0')));
  return { ...shape(ctx, row, await settledOf(ctx, [row])), placeOfSupply: row.placeOfSupply,
    lines: rows.map((l) => ({ id: l.id, gstRate: dec(l.gstRate).toString() as typeof l.gstRate, taxable: money(roundMoney(l.taxable)), tax: money(roundMoney(l.tax)),
      left: type !== 'invoice' ? null : { taxable: leftOf(l.taxable, credited.get(l.id)?.taxable), tax: leftOf(l.tax, credited.get(l.id)?.tax) } })) };
}

/** An opening invoice with its rate lines, for the credit note against it (RAD-166), which lib-sales writes; locked as
 * the note posts, so two notes of one invoice take turns over what's left of it (ADR-006 §1's documents step). */
export async function openingInvoiceToCredit(ctx: Ctx, id: string, forUpdate = false) {
  const tx = accountsTx(ctx);
  const inv = await rowOf(tx.select().from(openingInvoices).where(eq(openingInvoices.id, id)), forUpdate, 'There is no such opening invoice');
  const lines = await tx.select().from(openingInvoiceLines).where(eq(openingInvoiceLines.documentId, id)).orderBy(asc(openingInvoiceLines.lineNo));
  return { ...inv, lines };
}

/** The numbers of these opening invoices, in one read (the credit notes' approval queue, RAD-272). */
export async function openingInvoiceNumbers(ctx: Ctx, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await accountsTx(ctx).select({ id: openingInvoices.id, number: openingInvoices.number }).from(openingInvoices)
    .where(inArray(openingInvoices.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.number]));
}
