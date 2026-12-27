// Paying over what payroll holds back (ADR-014 §7, RAD-237): PF, ESIC, PT, LWF and salary TDS, each for one payroll month, by
// challan from a bank account, posting Dr the payable, Cr the bank (`statutory_payment`). What a month owes is its approved and
// paid payslips' figures; a payment is never more than is left. As GST payments (ADR-010 §13): a cancel is its own document.
//   locks (ADR-014 §6): the period FOR SHARE → the month's payroll_months rows FOR UPDATE (so a reopen and a second payment of the
//   same month take turns) → the series → the entry.
import { after, payrollMonths, payrollTx, payslips, statutoryPayments } from '@radcore/db/payroll';
import { holdPeriod, JOURNAL_SERIES, moneyAccount, postEntry, refuseIfMatched, reverseEntry } from '@radcore/lib-accounts';
import { dec, roundMoney, sum, type Decimal } from '@radcore/lib-common';
import { AppError, cursorOf, DATED_PAGE_KEY, defineSeries, found, holdSeries, nextNumber, pageRows, today, type Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { cancelStatutoryPayment, listStatutoryDues, listStatutoryPayments, payStatutory } from '../contract-statutory-payments.ts';
import { MIN_BATCH } from '../settings.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
type Scheme = In<typeof payStatutory>['scheme'];

/** Statutory payments' numbers: SP/YY-YY/NNNN. */
export const STATUTORY_PAYMENT_SERIES = defineSeries('payroll.statutory_payment', 'SP', { label: 'Statutory payments' });
const refuseAt = (code: string, message: string, path: (string | number)[]) => new AppError(code, message, [{ path, code, message }]);

const PAYABLE: Record<Scheme, string> = { pf: 'pf_payable', esic: 'esic_payable', pt: 'pt_payable', lwf: 'lwf_payable', tds: 'tds_payable' };
type Slip = typeof payslips.$inferSelect;
const FIGURE: Record<Scheme, (s: Slip) => Decimal> = {
  pf: (s) => sum([s.pfEmployee, s.pfEpf, s.pfEps, s.pfEdli, s.pfAdmin]), esic: (s) => sum([s.esicEmployee, s.esicEmployer]),
  pt: (s) => dec(s.pt), lwf: (s) => sum([s.lwfEmployee, s.lwfEmployer]), tds: (s) => dec(s.tds),
};
const SCHEMES = Object.keys(PAYABLE) as Scheme[];

/** The approved and paid payslips of the given months (regular and final alike), by month. */
async function slipsOf(ctx: Ctx, months: string[]): Promise<Map<string, Slip[]>> {
  const rows = await payrollTx(ctx).select({ month: payrollMonths.month, s: payslips }).from(payslips)
    .innerJoin(payrollMonths, eq(payrollMonths.id, payslips.monthId))
    .where(and(inArray(payrollMonths.month, months), inArray(payrollMonths.status, ['approved', 'paid'])));
  const by = new Map<string, Slip[]>();
  for (const { month, s } of rows) by.set(month, [...(by.get(month) ?? []), s]);
  return by;
}

/** What a scheme has been paid for a month: live payments only. */
const paidOf = (rows: { amount: string }[]) => roundMoney(sum(rows.map((r) => r.amount)));

/** GET /payroll/statutory-dues: the latest 36 approved months. */
export async function dues(ctx: Ctx): Promise<Out<typeof listStatutoryDues>> {
  const tx = payrollTx(ctx);
  const months = (await tx.select({ month: payrollMonths.month }).from(payrollMonths).where(inArray(payrollMonths.status, ['approved', 'paid']))
    .groupBy(payrollMonths.month).orderBy(desc(payrollMonths.month)).limit(36)).map((m) => m.month);
  if (months.length === 0) return { items: [] };
  const slips = await slipsOf(ctx, months);
  const paid = await tx.select({ month: statutoryPayments.month, scheme: statutoryPayments.scheme, amount: statutoryPayments.amount }).from(statutoryPayments)
    .where(and(inArray(statutoryPayments.month, months), isNull(statutoryPayments.cancelledAt)));
  const min = ctx.settings.get(MIN_BATCH);
  const items: Out<typeof listStatutoryDues>['items'] = [];
  for (const month of months) {
    for (const scheme of SCHEMES) {
      const covered = (slips.get(month) ?? []).filter((s) => FIGURE[scheme](s).gt(0));
      const owed = roundMoney(sum(covered.map((s) => FIGURE[scheme](s).toString())));
      const done = paidOf(paid.filter((p) => p.month === month && p.scheme === scheme));
      if (!dec(owed).gt(0) && !dec(done).gt(0)) continue;
      const hidden = covered.length < min && !ctx.can('pay:read');
      items.push({ scheme, month, people: covered.length, hidden, owed: hidden ? null : owed, paid: hidden ? null : done,
        left: hidden ? null : roundMoney(dec(owed).minus(done)) });
    }
  }
  return { items };
}

/** POST /payroll/statutory-payments. */
export async function payOver(ctx: Ctx, p: In<typeof payStatutory>): Promise<Out<typeof payStatutory>> {
  if (p.businessDate > today()) throw refuseAt('date_in_future', 'The date is after today', ['businessDate']);
  await holdPeriod(ctx, p.businessDate);
  if ((await moneyAccount(ctx, p.accountId)).cash) throw refuseAt('not_bank_account', 'PF, ESIC, PT, LWF and TDS are paid from a bank account', ['accountId']);
  const tx = payrollTx(ctx);
  await tx.select({ id: payrollMonths.id }).from(payrollMonths).where(eq(payrollMonths.month, p.month)).orderBy(asc(payrollMonths.id)).for('update');
  const covered = ((await slipsOf(ctx, [p.month])).get(p.month) ?? []).filter((s) => FIGURE[p.scheme](s).gt(0));
  const owed = roundMoney(sum(covered.map((s) => FIGURE[p.scheme](s).toString())));
  if (!dec(owed).gt(0)) throw refuseAt('nothing_owed', `Nothing is owed for ${p.scheme.toUpperCase()} for ${p.month}`, ['month']);
  // D-20: a total of a few people shows one person's pay, so recording it needs pay:read (as a small payroll batch, ADR-014 §6).
  const min = ctx.settings.get(MIN_BATCH);
  if (covered.length < min && !ctx.can('pay:read')) throw new AppError('batch_too_small', `Fewer than ${min} people are covered, so its total would show a person’s pay: someone with pay:read records it`);
  const left = roundMoney(dec(owed).minus(paidOf(await tx.select({ amount: statutoryPayments.amount }).from(statutoryPayments)
    .where(and(eq(statutoryPayments.month, p.month), eq(statutoryPayments.scheme, p.scheme), isNull(statutoryPayments.cancelledAt))))));
  if (dec(p.amount).gt(left)) throw refuseAt('over_owed', `Only ${left} is still owed for ${p.scheme.toUpperCase()} for ${p.month}`, ['amount']);
  await holdSeries(ctx, [JOURNAL_SERIES, STATUTORY_PAYMENT_SERIES]);
  const number = await nextNumber(ctx, STATUTORY_PAYMENT_SERIES, p.businessDate);
  const [row] = await tx.insert(statutoryPayments).values({ number, scheme: p.scheme, month: p.month, businessDate: p.businessDate, accountId: p.accountId,
    challanNumber: p.challanNumber, amount: p.amount }).returning({ id: statutoryPayments.id });
  const id = row?.id ?? '';
  const entry = await postEntry(ctx, { kind: 'statutory_payment', businessDate: p.businessDate, source: { table: 'statutory_payments', id },
    lines: [{ account: { system: PAYABLE[p.scheme] }, debit: p.amount }, { account: { id: p.accountId }, credit: p.amount }] });
  await tx.update(statutoryPayments).set({ postedEntryId: entry.id }).where(eq(statutoryPayments.id, id));
  return { id, number };
}

/** POST /payroll/statutory-payments/:id/cancel: the payment's mirror, dated on or after it; refused once its bank line is matched. */
export async function cancelOver(ctx: Ctx, c: In<typeof cancelStatutoryPayment>): Promise<Out<typeof cancelStatutoryPayment>> {
  if (c.businessDate > today()) throw refuseAt('date_in_future', 'The date is after today', ['businessDate']);
  await holdPeriod(ctx, c.businessDate);
  const tx = payrollTx(ctx);
  const p = await found(tx.select().from(statutoryPayments).where(eq(statutoryPayments.id, c.id)).limit(1).for('update'), 'There’s no such statutory payment');
  if (p.cancelledAt !== null || p.postedEntryId === null) throw new AppError('not_posted', 'Only a posted payment is cancelled');
  if (c.businessDate < p.businessDate) throw refuseAt('date_before_source', 'A cancellation is dated on or after what it cancels', ['businessDate']);
  await refuseIfMatched(ctx, p.postedEntryId);
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const mirror = await reverseEntry(ctx, { entryId: p.postedEntryId, businessDate: c.businessDate, reason: c.reason });
  await tx.update(statutoryPayments).set({ cancelledAt: new Date(), cancelReason: c.reason, cancelEntryId: mirror.id }).where(eq(statutoryPayments.id, p.id));
  return {};
}

/** GET /payroll/statutory-payments: newest business date first, then newest made, then id. */
export async function paymentsPage(ctx: Ctx, input: In<typeof listStatutoryPayments>): Promise<Out<typeof listStatutoryPayments>> {
  const key = cursorOf(DATED_PAGE_KEY, input.after);
  const rows = await payrollTx(ctx).select().from(statutoryPayments)
    .where(after([statutoryPayments.businessDate, statutoryPayments.createdAt, statutoryPayments.id], key && [key.date, key.at, key.id], 'desc'))
    .orderBy(desc(statutoryPayments.businessDate), desc(statutoryPayments.createdAt), desc(statutoryPayments.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ date: r.businessDate, at: r.createdAt, id: r.id }));
  return { items: page.map((r) => ({ id: r.id, number: r.number, scheme: r.scheme as Scheme, month: r.month, businessDate: r.businessDate, accountId: r.accountId,
    challanNumber: r.challanNumber, amount: roundMoney(r.amount), cancelled: r.cancelledAt !== null })), next };
}
