// Receipts, payments and refunds as they're read (M3-12, RAD-116; for ui-2's RAD-126): a page of them, newest first,
// and one with what it's applied to. Under payments:read, an all-only key, as receipts:print: payments isn't a scoped
// table, so a role sees every one or none.
import { accounts, accountsTx, after, onDates, parties, paymentAllocations, payments } from '@radcore/db/accounts';
import { dec, roundMoney, sum, type Decimal, type In, type Out } from '@radcore/lib-common';
import { awaitingApproval, cursorOf, DATED_PAGE_KEY, found, isoMoment, pageRows, type Ctx } from '@radcore/lib-platform';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lte, or, sum as sumOf } from 'drizzle-orm';
import type { getPaymentContract, getReceiptTotals, listPaymentsContract } from '../contract.ts';
import { paymentUsed } from './allocations.ts';
import { listFilterOf } from './list-filter.ts';
import { cashLimitSpec } from './payments.ts';

type Row = Out<typeof listPaymentsContract>['items'][number];

const columns = {
  id: payments.id, kind: payments.kind, status: payments.status, number: payments.number, partyId: payments.partyId, partyName: parties.name,
  businessDate: payments.businessDate, amount: payments.amount, tds: payments.tds, accountId: payments.accountId, accountName: accounts.name,
  reference: payments.reference, refundOf: payments.refundOfId, creditTable: payments.creditTable, creditId: payments.creditId,
  recordedAt: payments.createdAt, narration: payments.narration, cancelReason: payments.cancelReason,
};
const select = (ctx: Ctx) => accountsTx(ctx).select(columns).from(payments).innerJoin(parties, eq(parties.id, payments.partyId))
  .innerJoin(accounts, eq(accounts.id, payments.accountId));
const shown = (r: Awaited<ReturnType<ReturnType<typeof select>['execute']>>[number]): Omit<Row, 'left' | 'awaitingApproval'> => ({
  id: r.id, kind: r.kind as Row['kind'], status: r.status as Row['status'], number: r.number, partyId: r.partyId, partyName: r.partyName,
  businessDate: r.businessDate, amount: roundMoney(r.amount), tds: roundMoney(r.tds), accountId: r.accountId, accountName: r.accountName,
  reference: r.reference, refundOf: r.refundOf, credit: r.creditTable === null || r.creditId === null ? null : { table: r.creditTable, id: r.creditId },
  // The column's text keeps the page key's microseconds (momentKey); the answer carries it as an ISO moment (momentString).
  recordedAt: isoMoment(r.recordedAt),
});

/** What's left of each of these after its live allocations and posted refunds, as paymentUsed works one out, in two reads
 * for the page. */
async function leftOf(ctx: Ctx, rows: readonly { id: string; amount: string }[]) {
  if (rows.length === 0) return new Map<string, Row['left']>();
  const ids = rows.map((r) => r.id);
  const tx = accountsTx(ctx);
  const applied = await tx.select({ id: paymentAllocations.paymentId, direction: paymentAllocations.direction, amount: paymentAllocations.amount })
    .from(paymentAllocations).where(inArray(paymentAllocations.paymentId, ids));
  const refunded = await tx.select({ id: payments.refundOfId, amount: payments.amount }).from(payments)
    .where(and(inArray(payments.refundOfId, ids), eq(payments.status, 'posted')));
  return new Map(rows.map((r) => [r.id, roundMoney(dec(r.amount).minus(sum([
    ...applied.filter((a) => a.id === r.id).map((a) => (a.direction === 'apply' ? a.amount : dec(a.amount).neg())),
    ...refunded.filter((f) => f.id === r.id).map((f) => f.amount)])))]));
}

/** GET /payments (payments:read): newest first (by date, then the moment each was recorded, then id), a page at a time. */
export async function listPaymentsPage(ctx: Ctx, input: In<typeof listPaymentsContract>): Promise<Out<typeof listPaymentsContract>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const matched = await listFilterOf(ctx, { number: payments.number, partyId: payments.partyId, date: payments.businessDate }, input.filter);
  const rows = await select(ctx).where(and(
    matched,
    input.filter.kind === undefined ? undefined : eq(payments.kind, input.filter.kind),
    input.filter.status === undefined ? undefined : eq(payments.status, input.filter.status),
    input.filter.partyId === undefined ? undefined : eq(payments.partyId, input.filter.partyId),
    after([payments.businessDate, payments.createdAt, payments.id], key && [key.date, key.at, key.id], 'desc'),
  )).orderBy(desc(payments.businessDate), desc(payments.createdAt), desc(payments.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ date: r.businessDate, at: r.recordedAt, id: r.id }));
  const left = await leftOf(ctx, page.filter((r) => r.status === 'posted' && r.kind !== 'refund'));
  const waiting = await awaitingApproval(ctx, cashLimitSpec, page.filter((r) => r.status === 'draft').map((r) => r.id));
  return { items: page.map((r) => ({ ...shown(r), left: left.get(r.id) ?? null, awaitingApproval: waiting.has(r.id) })), next };
}

/** GET /payments/:id (payments:read): one, with its live allocations
 * (each one applied and not reversed) and what's left of it after those and its posted refunds. */
export async function getPaymentById(ctx: Ctx, { id }: In<typeof getPaymentContract>): Promise<Out<typeof getPaymentContract>> {
  const row = await found(select(ctx).where(eq(payments.id, id)).limit(1), 'There is no such payment');
  const tx = accountsTx(ctx);
  const applied = await tx.select({ id: paymentAllocations.id, documentTable: paymentAllocations.documentTable, documentId: paymentAllocations.documentId,
    amount: paymentAllocations.amount, businessDate: paymentAllocations.businessDate, direction: paymentAllocations.direction,
    reversesId: paymentAllocations.reversesId }).from(paymentAllocations).where(eq(paymentAllocations.paymentId, id))
    .orderBy(asc(paymentAllocations.businessDate), asc(paymentAllocations.postedAt), asc(paymentAllocations.id));
  const reversed = new Set(applied.flatMap((a) => (a.reversesId === null ? [] : [a.reversesId])));
  const live = applied.filter((a) => a.direction === 'apply' && !reversed.has(a.id));
  const used = await paymentUsed(ctx, id);
  const waiting = await awaitingApproval(ctx, cashLimitSpec, row.status === 'draft' ? [id] : []);
  return {
    ...shown(row), awaitingApproval: waiting.has(id), narration: row.narration, cancelReason: row.cancelReason,
    allocations: live.map((a) => ({ id: a.id, documentTable: a.documentTable, documentId: a.documentId, amount: roundMoney(a.amount),
      businessDate: a.businessDate })),
    allocated: roundMoney(used.allocated), refunded: roundMoney(used.refunded),
    // Only a posted receipt or payment has money left, as in the list: a draft's isn't received yet, a cancelled one's was
    // taken back (RAD-278 D-085), and a refund's is paid out.
    left: roundMoney(row.status === 'posted' && row.kind !== 'refund' ? dec(row.amount).minus(sum([used.allocated, used.refunded])) : dec('0')),
  };
}

/** GET /payments/receipt-totals (payments:read): the posted receipts' amounts by month, as the list's rows would sum. */
export async function receiptTotals(ctx: Ctx, { dates }: In<typeof getReceiptTotals>): Promise<Out<typeof getReceiptTotals>> {
  const rows = await accountsTx(ctx).select({ day: payments.businessDate, n: count(), total: sumOf(payments.amount) }).from(payments)
    .where(and(eq(payments.kind, 'receipt'), eq(payments.status, 'posted'), dates === undefined ? undefined : onDates(payments.businessDate, dates)))
    .groupBy(payments.businessDate).orderBy(payments.businessDate);
  const months = [...new Set(rows.map((r) => r.day.slice(0, 7)))].map((month) => {
    const own = rows.filter((r) => r.day.startsWith(month));
    return { month, count: own.reduce((n, r) => n + r.n, 0), total: roundMoney(sum(own.map((r) => r.total ?? '0'))) };
  });
  return { months, count: months.reduce((n, m) => n + m.count, 0), total: roundMoney(sum(months.map((m) => m.total))) };
}

/** What customers paid from `from` to `to`, by the money account it went into, less TDS: posted receipts less the refunds
 * of receipts and of credit notes (the sales report by payment, D-094). */
export async function moneyReceivedByAccount(ctx: Ctx, from: string, to: string): Promise<{ accountId: string; amount: string }[]> {
  const rows = await accountsTx(ctx).select({ accountId: payments.accountId, kind: payments.kind, amount: sumOf(payments.amount),
    tds: sumOf(payments.tds) }).from(payments)
    .where(and(eq(payments.status, 'posted'), gte(payments.businessDate, from), lte(payments.businessDate, to), or(eq(payments.kind, 'receipt'),
      and(eq(payments.kind, 'refund'), or(isNotNull(payments.refundOfId), eq(payments.creditTable, 'credit_notes'))))))
    .groupBy(payments.accountId, payments.kind);
  const net = new Map<string, Decimal>();
  for (const r of rows) {
    const moved = dec(r.amount ?? '0').minus(dec(r.tds ?? '0'));
    net.set(r.accountId, (net.get(r.accountId) ?? dec('0')).plus(r.kind === 'receipt' ? moved : moved.times('-1')));
  }
  return [...net].map(([accountId, amount]) => ({ accountId, amount: roundMoney(amount) }));
}
