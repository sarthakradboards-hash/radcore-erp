// The purchase register (D-108; ADR-009 §13): every posted bill between two dates, and the supplier notes against them as
// minus rows. A cancelled bill or return stays on its own date, with a reversed row on its cancellation's, so a month once
// read doesn't change and still matches GSTR-3B. The rows and the totals are the same set.
// shortcut: one page, no cursor, and every cancelled document before `to` is read for its date; page it when a month's
// rows are too many for one screen.
import { purchaseBills, purchasingTx, supplierCredits, supplierReturnDebits, supplierReturns } from '@radcore/db/purchasing';
import { entryDates, partyNames } from '@radcore/lib-accounts';
import { dec, roundMoney } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, between, eq, gte, isNotNull, lte, or, sql, type AnyColumn } from 'drizzle-orm';
import type { z } from 'zod';
import type { purchaseRegisterContract } from '../contract.ts';

const amount = (x: AnyColumn) => sql<string>`${x}::numeric(18,2)::text`;
const AMOUNTS = ['taxable', 'cgst', 'sgst', 'igst', 'roundOff', 'total', 'tds'] as const;
type Amounts = Record<(typeof AMOUNTS)[number], string>;
type Doc = Amounts & { id: string; kind: 'bill' | 'debit_note' | 'credit_note'; partyId: string; gstin: string | null; supplierNumber: string | null;
  supplierDate: string | null; number: string | null; date: string; cancelEntryId: string | null };

const amounts = (x: Amounts, sign: 1 | -1) =>
  Object.fromEntries(AMOUNTS.map((k) => [k, roundMoney(dec(x[k]).times(sign))])) as Record<keyof Amounts, ReturnType<typeof roundMoney>>;

export async function purchaseRegister(ctx: Ctx, { from, to }: z.output<(typeof purchaseRegisterContract)['input']>):
  Promise<z.input<(typeof purchaseRegisterContract)['output']>> {
  // Everyone's bills, so the all-only key is checked here (E7; the architect on RAD-278).
  if (!ctx.can('reports:read', { owner: '' })) throw new AppError('forbidden', 'You can’t see the accounts reports');
  if (from > to) throw new AppError('from_after_to', 'The start date is after the end date');
  const tx = purchasingTx(ctx);
  // Dated in the range, or cancelled, whose cancellation may be. A document cancelled with no entry was never posted.
  const bills = await tx.select({ id: purchaseBills.id, partyId: purchaseBills.partyId, gstin: purchaseBills.supplierGstin,
    supplierNumber: purchaseBills.supplierInvoiceNumber, supplierDate: purchaseBills.supplierInvoiceDate, number: purchaseBills.number,
    date: purchaseBills.businessDate, cancelEntryId: purchaseBills.cancelEntryId, taxable: amount(purchaseBills.taxable), cgst: amount(purchaseBills.cgst),
    sgst: amount(purchaseBills.sgst), igst: amount(purchaseBills.igst), roundOff: amount(purchaseBills.roundOff), total: amount(purchaseBills.total),
    tds: amount(purchaseBills.tds) }).from(purchaseBills)
    .where(and(lte(purchaseBills.businessDate, to), or(isNotNull(purchaseBills.cancelEntryId),
      and(eq(purchaseBills.status, 'posted'), gte(purchaseBills.businessDate, from)))));
  // A return's debit note: the GSTIN its bills printed. Its number and date are ours.
  const debits = await tx.select({ id: supplierReturns.id, partyId: supplierReturns.partyId, gstin: sql<string | null>`min(${purchaseBills.supplierGstin})`,
    number: supplierReturns.debitNoteNumber, date: supplierReturns.businessDate, cancelEntryId: supplierReturns.cancelEntryId,
    taxable: amount(supplierReturns.taxable), cgst: amount(supplierReturns.cgst), sgst: amount(supplierReturns.sgst), igst: amount(supplierReturns.igst),
    roundOff: amount(supplierReturns.roundOff), total: amount(supplierReturns.total) }).from(supplierReturns)
    .innerJoin(supplierReturnDebits, eq(supplierReturnDebits.returnId, supplierReturns.id))
    .innerJoin(purchaseBills, eq(purchaseBills.id, supplierReturnDebits.billId))
    .where(and(isNotNull(supplierReturns.total), lte(supplierReturns.businessDate, to), or(isNotNull(supplierReturns.cancelEntryId),
      and(eq(supplierReturns.status, 'posted'), gte(supplierReturns.businessDate, from)))))
    .groupBy(supplierReturns.id);
  const credits = await tx.select({ id: supplierCredits.id, partyId: supplierCredits.partyId, gstin: supplierCredits.supplierGstin,
    supplierNumber: supplierCredits.noteNumber, supplierDate: supplierCredits.noteDate, date: supplierCredits.businessDate,
    taxable: amount(supplierCredits.taxable), cgst: amount(supplierCredits.cgst), sgst: amount(supplierCredits.sgst), igst: amount(supplierCredits.igst),
    roundOff: amount(supplierCredits.roundOff), total: amount(supplierCredits.total) }).from(supplierCredits)
    .where(between(supplierCredits.businessDate, from, to));
  const docs: Doc[] = [
    ...bills.map((x) => ({ ...x, kind: 'bill' as const })),
    ...debits.map((x) => ({ ...x, kind: 'debit_note' as const, supplierNumber: null, supplierDate: null, tds: '0.00' })),
    ...credits.map((x) => ({ ...x, kind: 'credit_note' as const, number: null, cancelEntryId: null, tds: '0.00' })),
  ];
  const cancelled = await entryDates(ctx, docs.flatMap((d) => (d.cancelEntryId === null ? [] : [d.cancelEntryId])));
  // Bills add, notes take off; a reversal is the opposite of its document.
  const rows = docs.flatMap(({ cancelEntryId, ...d }) => {
    const sign = d.kind === 'bill' ? 1 : -1;
    const row = (date: string, reversed: boolean) => ({ ...d, ...amounts(d, reversed ? -sign as 1 | -1 : sign), date, reversed });
    const undone = cancelEntryId === null ? undefined : cancelled.get(cancelEntryId);
    return [row(d.date, false), ...(undone === undefined ? [] : [row(undone, true)])].filter((x) => x.date >= from && x.date <= to);
  }).sort((a, b) => a.date.localeCompare(b.date) || (a.number ?? '').localeCompare(b.number ?? '') || a.id.localeCompare(b.id));
  const totals = Object.fromEntries(AMOUNTS.map((k) => [k, roundMoney(rows.reduce((s, x) => s.plus(dec(x[k])), dec('0')))])) as
    Record<keyof Amounts, ReturnType<typeof roundMoney>>;
  const names = await partyNames(ctx, [...new Set(rows.map((r) => r.partyId))]);
  return { from, to, totals,
    rows: rows.map(({ partyId, gstin, ...r }) => ({ ...r, supplierName: names.get(partyId) ?? '', supplierGstin: gstin })) };
}
