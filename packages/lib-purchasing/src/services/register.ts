// The purchase register (D-108; ADR-009 §13): every posted bill between two dates, and the supplier notes against them as
// minus rows, in one query, so the rows and the totals are the same set.
// shortcut: one page, no cursor; page it when a month's rows are too many for one screen.
import { purchaseBills, purchasingTx, supplierCredits, supplierReturnDebits, supplierReturns } from '@radcore/db/purchasing';
import { partyNames } from '@radcore/lib-accounts';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, asc, between, eq, isNotNull, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { purchaseRegisterContract } from '../contract.ts';

type Kind = 'bill' | 'debit_note' | 'credit_note';
// Cast, so each side of the union has one type: a debit note's nulls are text, a bill's supplier date is a date.
const text = <T extends string | null = string | null>(x: AnyColumn | SQL, as: string) => sql<T>`${x}::text`.as(as);
const none = (as: string) => sql<string | null>`null::text`.as(as);
const amount = (x: AnyColumn, as: string) => sql<string>`${x}::numeric(18,2)::text`.as(as);
const minus = (x: AnyColumn, as: string) => sql<string>`(0 - ${x})::numeric(18,2)::text`.as(as);
const sum = (x: SQL.Aliased<string>) => sql<string>`coalesce(sum(${x}::numeric), 0)::numeric(18,2)::text`;

export async function purchaseRegister(ctx: Ctx, { from, to }: z.output<(typeof purchaseRegisterContract)['input']>):
  Promise<z.input<(typeof purchaseRegisterContract)['output']>> {
  if (from > to) throw new AppError('from_after_to', 'The start date is after the end date');
  const tx = purchasingTx(ctx);
  const bills = tx.select({ id: text<string>(purchaseBills.id, 'id'), kind: sql<Kind>`'bill'`.as('kind'), partyId: text<string>(purchaseBills.partyId, 'party_id'),
    gstin: text(purchaseBills.supplierGstin, 'gstin'), supplierNumber: text(purchaseBills.supplierInvoiceNumber, 'supplier_number'),
    supplierDate: text(purchaseBills.supplierInvoiceDate, 'supplier_date'), number: text(purchaseBills.number, 'number'),
    date: text<string>(purchaseBills.businessDate, 'date'), taxable: amount(purchaseBills.taxable, 'taxable'), cgst: amount(purchaseBills.cgst, 'cgst'),
    sgst: amount(purchaseBills.sgst, 'sgst'), igst: amount(purchaseBills.igst, 'igst'), roundOff: amount(purchaseBills.roundOff, 'round_off'),
    total: amount(purchaseBills.total, 'total'), tds: amount(purchaseBills.tds, 'tds') }).from(purchaseBills)
    .where(and(eq(purchaseBills.status, 'posted'), between(purchaseBills.businessDate, from, to)));
  // A return's debit note: the GSTIN its bills printed.
  const debits = tx.select({ id: text<string>(supplierReturns.id, 'id'), kind: sql<Kind>`'debit_note'`.as('kind'),
    partyId: text<string>(supplierReturns.partyId, 'party_id'), gstin: sql<string | null>`min(${purchaseBills.supplierGstin})`.as('gstin'),
    supplierNumber: none('supplier_number'), supplierDate: none('supplier_date'), number: text(supplierReturns.debitNoteNumber, 'number'),
    date: text<string>(supplierReturns.businessDate, 'date'), taxable: minus(supplierReturns.taxable, 'taxable'), cgst: minus(supplierReturns.cgst, 'cgst'),
    sgst: minus(supplierReturns.sgst, 'sgst'), igst: minus(supplierReturns.igst, 'igst'), roundOff: minus(supplierReturns.roundOff, 'round_off'),
    total: minus(supplierReturns.total, 'total'), tds: sql<string>`'0.00'`.as('tds') }).from(supplierReturns)
    .innerJoin(supplierReturnDebits, eq(supplierReturnDebits.returnId, supplierReturns.id))
    .innerJoin(purchaseBills, eq(purchaseBills.id, supplierReturnDebits.billId))
    .where(and(eq(supplierReturns.status, 'posted'), isNotNull(supplierReturns.total), between(supplierReturns.businessDate, from, to)))
    .groupBy(supplierReturns.id);
  const credits = tx.select({ id: text<string>(supplierCredits.id, 'id'), kind: sql<Kind>`'credit_note'`.as('kind'),
    partyId: text<string>(supplierCredits.partyId, 'party_id'), gstin: text(supplierCredits.supplierGstin, 'gstin'),
    supplierNumber: text(supplierCredits.noteNumber, 'supplier_number'), supplierDate: text(supplierCredits.noteDate, 'supplier_date'), number: none('number'),
    date: text<string>(supplierCredits.businessDate, 'date'), taxable: minus(supplierCredits.taxable, 'taxable'), cgst: minus(supplierCredits.cgst, 'cgst'),
    sgst: minus(supplierCredits.sgst, 'sgst'), igst: minus(supplierCredits.igst, 'igst'), roundOff: minus(supplierCredits.roundOff, 'round_off'),
    total: minus(supplierCredits.total, 'total'), tds: sql<string>`'0.00'`.as('tds') }).from(supplierCredits)
    .where(between(supplierCredits.businessDate, from, to));
  const register = unionAll(bills, debits, credits).as('register');
  const rows = await tx.select().from(register).orderBy(asc(register.date), asc(register.number), asc(register.id));
  const [totals] = await tx.select({ taxable: sum(register.taxable), cgst: sum(register.cgst), sgst: sum(register.sgst), igst: sum(register.igst),
    roundOff: sum(register.roundOff), total: sum(register.total), tds: sum(register.tds) }).from(register);
  const names = await partyNames(ctx, [...new Set(rows.map((r) => r.partyId))]);
  return { from, to, totals: totals!,
    rows: rows.map(({ partyId, gstin, ...r }) => ({ ...r, supplierName: names.get(partyId) ?? '', supplierGstin: gstin })) };
}
