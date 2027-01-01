// What we owe suppliers (RAD-274; ADR-009 §13): the To pay list and one supplier's open bills, from the payables
// ageing's own balances and v_open_bills, so the two always agree. A credit is what its own entry debits to Creditors.
import { accounts, accountsTx, creditApplications, journalEntries, journalLines, parties } from '@radcore/db/accounts';
import { vBuyingDocumentRefs, vOpenBills, vOpeningDocuments } from '@radcore/db/views';
import { addDays, dec, roundMoney, type Decimal, type In, type Out } from '@radcore/lib-common';
import { found, today, type Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, inArray, isNull, sum } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { getToPay, listToPay } from '../contract.ts';
import { balancesByParty } from './ageing.ts';
import { DEFAULT_CREDIT_DAYS } from './payments.ts';

/** Who may see a document's supplier number: whoever reads every document of its kind. An opening one needs no more. */
const NUMBER_KEYS: Record<string, 'purchasing:read' | 'expenses:read'> = { purchase_bills: 'purchasing:read', expenses: 'expenses:read',
  supplier_returns: 'purchasing:read', supplier_credits: 'purchasing:read' };
const CREDIT_TABLES = ['supplier_returns', 'supplier_credits', 'opening_payments'] as const;
const SOURCES = ['purchase_bills', 'expenses', 'opening_bills', ...CREDIT_TABLES];

/** Reads these documents' supplier numbers (the two views, ADR-001 §5): null to someone who may not read every one of its
 * kind, or where there is none. */
export async function supplierNumbers(ctx: Ctx, ids: readonly string[]): Promise<(table: string, id: string) => string | null> {
  const tx = accountsTx(ctx);
  const refs = ids.length === 0 ? [] : [
    ...await tx.select({ id: vBuyingDocumentRefs.documentId, number: vBuyingDocumentRefs.number }).from(vBuyingDocumentRefs)
      .where(inArray(vBuyingDocumentRefs.documentId, [...ids])),
    ...await tx.select({ id: vOpeningDocuments.documentId, number: vOpeningDocuments.number }).from(vOpeningDocuments)
      .where(inArray(vOpeningDocuments.documentId, [...ids])),
  ];
  const number = new Map(refs.map((r) => [r.id, r.number]));
  return (table, id) => {
    const key = NUMBER_KEYS[table];
    return key === undefined || ctx.can(key, { owner: '' }) ? number.get(id) ?? null : null;
  };
}

type Due = { due: string | null; open: string | null };
type Sums = { outstanding: Decimal; overdue: Decimal; dueThisWeek: Decimal; oldestDue: string | null; notOnABill: Decimal; advances: Decimal };
const nil = dec('0');

function sumsOf(balance: Decimal, bills: readonly Due[], on: string): Sums {
  const weekEnd = addDays(on, 6);
  const add = (keep: (due: string) => boolean) => bills.reduce((t, b) => (keep(b.due ?? on) ? t.plus(dec(b.open ?? '0')) : t), nil);
  const open = add(() => true), rest = balance.minus(open);
  // An advance is never taken off what is owed, not even the same supplier's (D-048): owed less advances is the balance.
  const notOnABill = rest.gt(0) ? rest : nil;
  return { outstanding: open.plus(notOnABill), overdue: add((d) => d < on), dueThisWeek: add((d) => d >= on && d <= weekEnd),
    oldestDue: bills.map((b) => b.due ?? on).toSorted()[0] ?? null, notOnABill, advances: rest.lt(0) ? rest.neg() : nil };
}
const total = (all: readonly Sums[]): Sums => all.reduce((t, s) => ({ outstanding: t.outstanding.plus(s.outstanding), overdue: t.overdue.plus(s.overdue),
  dueThisWeek: t.dueThisWeek.plus(s.dueThisWeek), oldestDue: [t.oldestDue, s.oldestDue].filter((d) => d !== null).toSorted()[0] ?? null,
  notOnABill: t.notOnABill.plus(s.notOnABill), advances: t.advances.plus(s.advances) }),
{ outstanding: nil, overdue: nil, dueThisWeek: nil, oldestDue: null, notOnABill: nil, advances: nil });
const shown = (s: Sums) => ({ outstanding: roundMoney(s.outstanding), overdue: roundMoney(s.overdue), dueThisWeek: roundMoney(s.dueThisWeek),
  oldestDue: s.oldestDue, notOnABill: roundMoney(s.notOnABill), advances: roundMoney(s.advances) });

/** GET /to-pay.
 * shortcut: every supplier's balance and open bills are summed here, then paged by position, as To collect does; a
 * grouped query takes over when the suppliers owed run into the thousands. */
export async function toPayPage(ctx: Ctx, { filter: { due }, after, limit }: In<typeof listToPay>): Promise<Out<typeof listToPay>> {
  const tx = accountsTx(ctx);
  const on = today();
  const balances = await balancesByParty(ctx, 'payable');
  const bills = Map.groupBy(await tx.select({ partyId: vOpenBills.partyId, due: vOpenBills.dueDate, open: sum(vOpenBills.open) })
    .from(vOpenBills).where(eq(vOpenBills.side, 'payable')).groupBy(vOpenBills.partyId, vOpenBills.dueDate), (b) => b.partyId ?? '');
  // The ageing's own set: a balance that isn't zero, or an open bill.
  const ids = [...new Set([...[...balances].filter(([, b]) => !b.isZero()).map(([id]) => id), ...bills.keys()])];
  const names = ids.length === 0 ? [] : await tx.select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, ids));
  const rows = names.map((p) => ({ partyId: p.id, name: p.name, sums: sumsOf(balances.get(p.id) ?? nil, bills.get(p.id) ?? [], on) }))
    .toSorted((a, b) => b.sums.overdue.cmp(a.sums.overdue) || b.sums.outstanding.cmp(a.sums.outstanding) || a.name.localeCompare(b.name) || a.partyId.localeCompare(b.partyId));
  const totals = total(rows.map((r) => r.sums));
  const kept = due === undefined ? rows : rows.filter((r) => (due === 'overdue' ? r.sums.overdue : r.sums.dueThisWeek).gt(0));
  const start = after === undefined ? 0 : Number(after);
  return { items: kept.slice(start, start + limit).map(({ sums, ...p }) => ({ ...p, ...shown(sums) })),
    next: start + limit < kept.length ? String(start + limit) : null, totals: shown(totals) };
}

/** GET /to-pay/:id. */
export async function toPayParty(ctx: Ctx, { id }: In<typeof getToPay>): Promise<Out<typeof getToPay>> {
  const tx = accountsTx(ctx);
  const party = await found(tx.select({ id: parties.id, name: parties.name, creditDays: parties.creditDays }).from(parties)
    .where(eq(parties.id, id)).limit(1), 'There is no such party');
  const on = today();
  const bills = await tx.select({ table: vOpenBills.documentTable, id: vOpenBills.documentId, date: vOpenBills.billDate, due: vOpenBills.dueDate,
    amount: vOpenBills.amount, paid: vOpenBills.paid, open: vOpenBills.open }).from(vOpenBills)
    .where(and(eq(vOpenBills.side, 'payable'), eq(vOpenBills.partyId, id)))
    .orderBy(asc(vOpenBills.dueDate), asc(vOpenBills.billDate), asc(vOpenBills.documentId));
  // The supplier's bills and credits as they stand on Creditors: each one's entry, unless reversed.
  const reversal = alias(journalEntries, 'reversal');
  const entries = await tx.select({ table: journalEntries.sourceTable, id: journalEntries.sourceId, number: journalEntries.number,
    date: journalEntries.businessDate, debit: sum(journalLines.debit) }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId)).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(reversal, eq(reversal.reversesEntryId, journalEntries.id))
    .where(and(eq(accounts.systemKey, 'creditors'), eq(journalLines.partyId, id), inArray(journalEntries.sourceTable, SOURCES),
      isNull(journalEntries.reversesEntryId), isNull(reversal.id)))
    .groupBy(journalEntries.id).orderBy(asc(journalEntries.businessDate), asc(journalEntries.number));
  const credits = entries.filter((e) => (CREDIT_TABLES as readonly string[]).includes(e.table));
  const applications = credits.length === 0 ? [] : await tx.select().from(creditApplications)
    .where(inArray(creditApplications.creditId, credits.map((c) => c.id)))
    .orderBy(desc(creditApplications.businessDate), desc(creditApplications.postedAt), desc(creditApplications.id));
  const undone = new Set(applications.map((a) => a.reversesId));
  const live = applications.filter((a) => a.direction === 'apply' && !undone.has(a.id));
  const unused = credits.map((c) => ({ ...c, left: live.filter((a) => a.creditId === c.id)
    .reduce((t, a) => t.minus(dec(a.amount)), dec(c.debit ?? '0')) })).filter((c) => c.left.gt(0));
  const applied = live.slice(0, 50);
  const numberOf = await supplierNumbers(ctx, [...new Set([...bills.map((b) => b.id ?? ''), ...unused.map((c) => c.id),
    ...applied.flatMap((a) => [a.creditId, a.documentId])])]);
  const entry = new Map(entries.map((e) => [e.id, e.number]));
  const entryNumber = (of: string) => entry.get(of) ?? '';
  const balance = (await balancesByParty(ctx, 'payable', [id])).get(id) ?? nil;
  const creditDays = party.creditDays ?? ctx.settings.get(DEFAULT_CREDIT_DAYS);
  return {
    party: { id: party.id, name: party.name, creditDays },
    ...shown(sumsOf(balance, bills, on)),
    bills: bills.map((b) => ({ table: b.table ?? '', id: b.id ?? '', entryNumber: entryNumber(b.id ?? ''),
      number: numberOf(b.table ?? '', b.id ?? ''), date: b.date ?? on, due: b.due ?? on,
      overdue: (b.due ?? on) < on, amount: roundMoney(dec(b.amount ?? '0')), paid: roundMoney(dec(b.paid ?? '0')),
      open: roundMoney(dec(b.open ?? '0')) })),
    credits: unused.map((c) => ({ table: c.table as (typeof CREDIT_TABLES)[number], id: c.id, entryNumber: c.number,
      number: numberOf(c.table, c.id), date: c.date, amount: roundMoney(dec(c.debit ?? '0')), left: roundMoney(c.left) })),
    applied: applied.map((a) => ({ id: a.id, creditTable: a.creditTable, creditId: a.creditId, creditNumber: numberOf(a.creditTable, a.creditId),
      creditEntryNumber: entryNumber(a.creditId), documentTable: a.documentTable, documentId: a.documentId,
      documentNumber: numberOf(a.documentTable, a.documentId), documentEntryNumber: entryNumber(a.documentId),
      amount: roundMoney(dec(a.amount)), date: a.businessDate })),
  };
}
