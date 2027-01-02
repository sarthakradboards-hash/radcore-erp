// Allocations and credit applications (M3-12, RAD-116 part 2; ADR-005 §7a, the architect's ruling). A receipt or
// payment is applied to documents another module owns, named by table and id; a credit to a charge on its side. What
// lib-accounts can say first, it says first: the payment's kind, that it's posted, and its own cap. The document's
// side, party, status and total are another module's, so the database checks them at commit (RA006), each rule by its
// constraint name, which the route's contract maps to a code (ADR-005 §9). A mistake is undone by a reverse row.
import { accountsTx, creditApplications, paymentAllocations, payments } from '@radcore/db/accounts';
import { vDocumentPaid } from '@radcore/db/views';
import { dec, roundMoney, sum, type In, type Money, type Out } from '@radcore/lib-common';
import { AppError, found, today, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type {
  allocatePaymentContract, applyCreditContract, reverseAllocationContract, reverseCreditApplicationContract,
} from '../contract.ts';
import { holdPeriod } from './journal.ts';

const refuse = (code: string, message: string): never => { throw new AppError(code, message); };
/** A ledger row's date (ADR-005 §6): not after today, then the period lock, shared, before any other lock (§7a). */
export async function dated(ctx: Ctx, businessDate: string): Promise<void> {
  if (businessDate > today()) refuse('date_in_future', 'The date is after today');
  await holdPeriod(ctx, businessDate);
}
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const net = (rows: readonly { direction: string; amount: string }[]) =>
  sum(rows.map((r) => (r.direction === 'apply' ? r.amount : dec(r.amount).neg())));

/** What a payment has used: its net allocations and its posted refunds, which share its amount (gross of TDS, F8). */
export async function paymentUsed(ctx: Ctx, paymentId: string) {
  const tx = accountsTx(ctx);
  const applied = await tx.select({ direction: paymentAllocations.direction, amount: paymentAllocations.amount }).from(paymentAllocations)
    .where(eq(paymentAllocations.paymentId, paymentId));
  const refunded = await tx.select({ amount: payments.amount }).from(payments)
    .where(and(eq(payments.refundOfId, paymentId), eq(payments.status, 'posted')));
  return { allocated: net(applied), refunded: sum(refunded.map((r) => r.amount)) };
}

/** The payments under a TDS section each save made, by its ctx (one per transaction). */
const advancesOf = new WeakMap<Ctx, Set<string>>();
/** For payments.ts: this save made a payment under a TDS section, so it isn't applied in this save. */
export function madeAdvance(ctx: Ctx, paymentId: string): void {
  advancesOf.set(ctx, (advancesOf.get(ctx) ?? new Set()).add(paymentId));
}

/** POST /payments/:id/allocations: applies a posted receipt or payment to documents, within what's left of it. */
export async function allocatePayment(ctx: Ctx, a: In<typeof allocatePaymentContract>): Promise<Out<typeof allocatePaymentContract>> {
  await dated(ctx, a.businessDate);
  const tx = accountsTx(ctx);
  const p = await found(tx.select().from(payments).where(eq(payments.id, a.id)).limit(1).for('update'), 'There’s no such payment');
  if (a.businessDate < p.businessDate) refuse('date_before_source', 'An allocation is dated on or after its payment');
  if (p.kind === 'refund') refuse('not_allocatable', 'A refund pays a receipt back; it isn’t applied to documents');
  if (p.status !== 'posted') refuse('not_posted', 'Only a posted payment is applied');
  // A payment that deducts TDS is an advance: a bill deducts its own, so it isn't applied in the save that made it;
  // applied later, it changes neither row (the architect on RAD-158).
  if (advancesOf.get(ctx)?.has(p.id) === true) refuse('tds_on_applied_payment', 'A payment that deducts TDS is an advance: apply it to a bill in a later save');
  const { allocated, refunded } = await paymentUsed(ctx, p.id);
  if (allocated.plus(refunded).plus(sum(a.lines.map((l) => l.amount))).gt(p.amount)) {
    refuse('exceeds_payment', 'That’s more than is left of the payment');
  }
  // Rows in document order, so their deferred checks lock the documents in order, after the payment (ADR-005 §7a); a
  // uuid sorts as its lower-case text does in PostgreSQL.
  const lines = a.lines.toSorted((x, y) => cmp(x.documentTable, y.documentTable) || cmp(x.documentId.toLowerCase(), y.documentId.toLowerCase()));
  const rows = await tx.insert(paymentAllocations).values(lines.map((l) => ({ paymentId: p.id, documentTable: l.documentTable,
    documentId: l.documentId, direction: 'apply', amount: l.amount, businessDate: a.businessDate }))).returning({ id: paymentAllocations.id });
  return { ids: rows.map((r) => r.id) };
}

/** POST /allocations/:id/reverse: undoes one apply, whole, once. */
export async function reverseAllocation(ctx: Ctx, { id, businessDate }: In<typeof reverseAllocationContract>):
  Promise<Out<typeof reverseAllocationContract>> {
  await dated(ctx, businessDate);
  const tx = accountsTx(ctx);
  const row = await found(tx.select().from(paymentAllocations).where(and(eq(paymentAllocations.id, id), eq(paymentAllocations.direction, 'apply')))
    .limit(1), 'There’s no such allocation');
  // The payment first, as an apply locks it, before the check locks the document (ADR-005 §7a).
  await tx.select({ id: payments.id }).from(payments).where(eq(payments.id, row.paymentId)).for('update');
  if (businessDate < row.businessDate) refuse('date_before_source', 'A reversal is dated on or after what it reverses');
  const [reversal] = await tx.insert(paymentAllocations).values({ paymentId: row.paymentId, documentTable: row.documentTable,
    documentId: row.documentId, direction: 'reverse', amount: row.amount, reversesId: row.id, businessDate }).returning({ id: paymentAllocations.id });
  return { id: reversal?.id ?? refuse('server_error', 'The reversal was not stored') };
}

/** POST /credit-applications: applies a posted credit to a posted charge on its side, of its party (all checked at
 * commit, by name). */
export async function applyCredit(ctx: Ctx, c: In<typeof applyCreditContract>): Promise<Out<typeof applyCreditContract>> {
  await dated(ctx, c.businessDate);
  // One row, whose check locks the credit, then the charge (§7a), and checks both dates: both rows are another module's.
  const [row] = await accountsTx(ctx).insert(creditApplications).values({ creditTable: c.creditTable, creditId: c.creditId,
    documentTable: c.documentTable, documentId: c.documentId, direction: 'apply', amount: c.amount, businessDate: c.businessDate }).returning({ id: creditApplications.id });
  return { id: row?.id ?? refuse('server_error', 'The credit application was not stored') };
}

/** POST /credit-applications/:id/reverse: undoes one credit application, whole, once. */
export async function reverseCreditApplication(ctx: Ctx, { id, businessDate }: In<typeof reverseCreditApplicationContract>):
  Promise<Out<typeof reverseCreditApplicationContract>> {
  await dated(ctx, businessDate);
  const tx = accountsTx(ctx);
  const row = await found(tx.select().from(creditApplications)
    .where(and(eq(creditApplications.id, id), eq(creditApplications.direction, 'apply'))).limit(1), 'There’s no such credit application');
  if (businessDate < row.businessDate) refuse('date_before_source', 'A reversal is dated on or after what it reverses');
  // The credit is another module's row, so its lock is the check's, taken before the charge's (§7a).
  const [reversal] = await tx.insert(creditApplications).values({ creditTable: row.creditTable, creditId: row.creditId,
    documentTable: row.documentTable, documentId: row.documentId, direction: 'reverse', amount: row.amount, reversesId: row.id,
    businessDate }).returning({ id: creditApplications.id });
  return { id: reversal?.id ?? refuse('server_error', 'The reversal was not stored') };
}

/** For a charge's owner (lib-sales, for commission): the credit applications on these documents, a reverse row negative.
 * Not record-scoped, as creditApplicationsOf: the owner has seen the documents under its own key. */
export async function creditsOn(ctx: Ctx, documentTable: string, documentIds: readonly string[]):
  Promise<{ documentId: string; creditTable: string; creditId: string; amount: Money }[]> {
  const rows = await accountsTx(ctx).select({ documentId: creditApplications.documentId, creditTable: creditApplications.creditTable,
    creditId: creditApplications.creditId, direction: creditApplications.direction, amount: creditApplications.amount })
    .from(creditApplications)
    .where(and(eq(creditApplications.documentTable, documentTable), inArray(creditApplications.documentId, [...documentIds])));
  return rows.map(({ direction, ...r }) => ({ ...r, amount: (direction === 'apply' ? r.amount : `-${r.amount}`) as Money }));
}

/** For a credit's owner (lib-sales for credit notes, RAD-114): the credit's applications, oldest first, each with whether
 * a reverse row undoes it, so its screen can offer the reversal (POST /credit-applications/:id/reverse). The table isn't
 * record-scoped: the owner has seen the credit under its own key, as with paidOf. */
export async function creditApplicationsOf(ctx: Ctx, creditTable: string, creditId: string):
  Promise<{ id: string; documentTable: string; documentId: string; amount: Money; businessDate: string; reversed: boolean }[]> {
  const tx = accountsTx(ctx);
  const applied = await tx.select({ id: creditApplications.id, documentTable: creditApplications.documentTable,
    documentId: creditApplications.documentId, amount: creditApplications.amount, businessDate: creditApplications.businessDate })
    .from(creditApplications)
    .where(and(eq(creditApplications.creditTable, creditTable), eq(creditApplications.creditId, creditId), eq(creditApplications.direction, 'apply')))
    // Oldest first: by date, then when each was posted (rows of one save share it), then id.
    .orderBy(asc(creditApplications.businessDate), asc(creditApplications.postedAt), asc(creditApplications.id));
  // reverses_id is unique: each apply row has at most one reversal.
  const reversed = applied.length === 0 ? new Set<string>() : new Set((await tx.select({ of: creditApplications.reversesId })
    .from(creditApplications).where(inArray(creditApplications.reversesId, applied.map((a) => a.id)))).map((r) => r.of));
  return applied.map((a) => ({ ...a, amount: a.amount as Money, reversed: reversed.has(a.id) }));
}

/** For a document's owner (lib-sales for invoices): what has been paid against each of these, allocated and credited.
 * The owner subtracts `paid` from its own `total`; a document with nothing applied isn't in the map. */
export async function paidOf(ctx: Ctx, documentTable: string, ids: readonly string[]):
  Promise<ReadonlyMap<string, { allocated: Money; credited: Money; paid: Money }>> {
  if (ids.length === 0) return new Map();
  const rows = await accountsTx(ctx).select().from(vDocumentPaid)
    .where(and(eq(vDocumentPaid.documentTable, documentTable), inArray(vDocumentPaid.documentId, [...ids])));
  return new Map(rows.map((r) => [r.documentId ?? '', { allocated: roundMoney(r.allocated ?? '0'), credited: roundMoney(r.credited ?? '0'),
    paid: roundMoney(r.paid ?? '0') }]));
}

/** For a document's owner (lib-sales: a job's invoice, RAD-188): the money applied to these documents (receipts in, or payments out on a supplier's bill) and not since reversed, oldest first. Not record-scoped, as paidOf. */
export async function receiptsApplied(ctx: Ctx, documentTable: string, ids: readonly string[]): Promise<{ paymentId: string; number: string; businessDate: string; amount: Money }[]> {
  if (ids.length === 0) return [];
  const tx = accountsTx(ctx);
  const applied = await tx.select({ id: paymentAllocations.id, paymentId: payments.id, number: payments.number, businessDate: payments.businessDate, amount: paymentAllocations.amount })
    .from(paymentAllocations).innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(eq(paymentAllocations.documentTable, documentTable), inArray(paymentAllocations.documentId, [...ids]), eq(paymentAllocations.direction, 'apply'),
      inArray(payments.kind, ['receipt', 'payment']), eq(payments.status, 'posted')))
    .orderBy(asc(payments.businessDate), asc(payments.number));
  const undone = applied.length === 0 ? [] : await tx.select({ of: paymentAllocations.reversesId }).from(paymentAllocations)
    .where(inArray(paymentAllocations.reversesId, applied.map((a) => a.id)));
  return applied.filter((a) => !undone.some((u) => u.of === a.id)).map((a) => ({ paymentId: a.paymentId, number: a.number ?? '', businessDate: a.businessDate, amount: a.amount as Money }));
}

/** For a credit's owner (lib-sales for credit notes): the posted payments that refunded it. */
export async function refundsOf(ctx: Ctx, creditTable: string, creditId: string): Promise<{ id: string; number: string }[]> {
  const rows = await accountsTx(ctx).select({ id: payments.id, number: payments.number }).from(payments)
    .where(and(eq(payments.creditTable, creditTable), eq(payments.creditId, creditId), eq(payments.status, 'posted')))
    .orderBy(asc(payments.businessDate), asc(payments.number));
  return rows.map((r) => ({ id: r.id, number: r.number ?? '' }));
}
