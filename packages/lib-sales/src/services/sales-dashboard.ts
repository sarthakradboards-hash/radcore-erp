// GET /sales/dashboard (RAD-211): the invoice list's posted rows, summed in SQL by day and payment status, then by month
// here: its scope (listScope), its dates and its payment status conditions (paymentStatusWhere), not copies of them.
import { creditNotes, invoices, onDates, salesTx } from '@radcore/db/sales';
import { vDocumentPaid } from '@radcore/db/views';
import { paymentStatusWhere } from '@radcore/lib-accounts';
import { roundMoney, sum, type In, type Out } from '@radcore/lib-common';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { and, count, eq, sum as sumOf } from 'drizzle-orm';
import type { getSalesDashboard } from '../contract.ts';

type Split = Out<typeof getSalesDashboard>['byStatus'];
const STATUSES = ['not_paid', 'partially_paid', 'paid', 'reversed'] as const;
const split = (of: (s: (typeof STATUSES)[number]) => string): Split => ({ not_paid: of('not_paid'), partially_paid: of('partially_paid'), paid: of('paid'), reversed: of('reversed') });

export async function salesDashboard(ctx: Ctx, { dates }: In<typeof getSalesDashboard>): Promise<Out<typeof getSalesDashboard>> {
  const is = paymentStatusWhere(invoices.total);
  // The list's rows with their status flags, as a subquery: the flags are then columns to group by.
  const posted = salesTx(ctx).select({ day: invoices.businessDate, not_paid: is.not_paid.as('not_paid'), partially_paid: is.partially_paid.as('partially_paid'),
    paid: is.paid.as('paid'), reversed: is.reversed.as('reversed'), total: invoices.total }).from(invoices)
    .leftJoin(vDocumentPaid, and(eq(vDocumentPaid.documentTable, 'invoices'), eq(vDocumentPaid.documentId, invoices.id)))
    .where(and(eq(invoices.status, 'posted'), listScope(ctx, 'sales:read', invoices.owner), dates === undefined ? undefined : onDates(invoices.businessDate, dates))).as('posted');
  const rows = await salesTx(ctx).select({ day: posted.day, not_paid: posted.not_paid, partially_paid: posted.partially_paid, paid: posted.paid,
    reversed: posted.reversed, n: count(), total: sumOf(posted.total) }).from(posted)
    .groupBy(posted.day, posted.not_paid, posted.partially_paid, posted.paid, posted.reversed).orderBy(posted.day);
  // Posted credit notes by their own day, each under its invoice's status, so the split stays what was really sold. A
  // note against an opening invoice stays out: that invoice was never in these totals.
  const credit = salesTx(ctx).select({ day: creditNotes.businessDate, not_paid: is.not_paid.as('not_paid'), partially_paid: is.partially_paid.as('partially_paid'),
    paid: is.paid.as('paid'), reversed: is.reversed.as('reversed'), total: creditNotes.total }).from(creditNotes)
    .innerJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
    .leftJoin(vDocumentPaid, and(eq(vDocumentPaid.documentTable, 'invoices'), eq(vDocumentPaid.documentId, invoices.id)))
    .where(and(eq(creditNotes.status, 'posted'), listScope(ctx, 'sales:read', creditNotes.owner), dates === undefined ? undefined : onDates(creditNotes.businessDate, dates))).as('credit');
  const notes = await salesTx(ctx).select({ day: credit.day, not_paid: credit.not_paid, partially_paid: credit.partially_paid, paid: credit.paid,
    reversed: credit.reversed, total: sumOf(credit.total) }).from(credit)
    .groupBy(credit.day, credit.not_paid, credit.partially_paid, credit.paid, credit.reversed);
  const months = [...new Set([...rows, ...notes].map((r) => r.day.slice(0, 7)))].toSorted().map((month) => {
    const own = rows.filter((r) => r.day.startsWith(month));
    const back = notes.filter((r) => r.day.startsWith(month));
    const credited = roundMoney(sum(back.map((r) => r.total ?? '0')));
    // A day's group is in one status at most: the status is its true flag, none for an invoice with no status.
    const by = (s: (typeof STATUSES)[number]) => roundMoney(sum(own.filter((r) => r[s] === true).map((r) => r.total ?? '0'))
      .minus(sum(back.filter((r) => r[s] === true).map((r) => r.total ?? '0'))));
    return { month, count: own.reduce((n, r) => n + r.n, 0), total: roundMoney(sum(own.map((r) => r.total ?? '0'))), byStatus: split(by), credited };
  });
  return { months, count: months.reduce((n, m) => n + m.count, 0), total: roundMoney(sum(months.map((m) => m.total))), credited: roundMoney(sum(months.map((m) => m.credited))),
    byStatus: split((s) => roundMoney(sum(months.map((m) => m.byStatus[s])))) };
}
