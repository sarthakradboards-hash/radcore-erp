// Paying an approved month (ADR-014 §6, RAD-216): the months' list and the two ways of recording a batch.
//   locks: the period FOR SHARE → the payroll month → the series → the entry.
import { payrollBatches, payrollMonths, payrollTx, payslips } from '@radcore/db/payroll';
import { holdPeriod, JOURNAL_SERIES, moneyAccountRefusal, postEntry } from '@radcore/lib-accounts';
import { dec, roundMoney, sum } from '@radcore/lib-common';
import { namesOf } from '@radcore/lib-hr';
import { AppError, awaitingApproval, holdSeries, principalId, roleOf, today, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { listPayrollMonths, payMonth, payMonthAsOwner } from '../contract-runs.ts';
import { MIN_BATCH } from '../settings.ts';
import { PAYSLIP_EMAIL } from './payslip-email.ts';
import { monthSpec, rule } from './runs.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
type Month = typeof payrollMonths.$inferSelect;
/** The Owner's own way never reaches past two payslips, however high min_batch is set. */
const OWNER_MOST = 2;

/** Records a batch, once `refuse` has said who may. */
async function record(ctx: Ctx, { id, accountId, payslipIds }: In<typeof payMonth>, refuse: (m: Month) => Promise<void>): Promise<Out<typeof payMonth>> {
  await holdPeriod(ctx, today());
  const tx = payrollTx(ctx);
  const [m] = await tx.select().from(payrollMonths).where(eq(payrollMonths.id, id)).for('update');
  if (m === undefined) throw new AppError('not_found', 'There is no such payroll month');
  if (m.status !== 'approved') throw new AppError('month_not_approved', 'Only an approved month is paid');
  await refuse(m);
  if ((await moneyAccountRefusal(ctx, accountId)) !== null) throw new AppError('not_money_account', 'Pay from Cash or a bank account');
  // A payslip of nothing needs no payment: only what is owed is batched, and the month is paid when none of that is left.
  const unpaid = (await tx.select().from(payslips).where(and(eq(payslips.monthId, id), isNull(payslips.batchId))).orderBy(asc(payslips.id)).for('update')).filter((p) => dec(p.net).gt(0));
  const chosen = payslipIds === undefined ? unpaid : unpaid.filter((p) => payslipIds.includes(p.id));
  if (chosen.length === 0 || (payslipIds !== undefined && chosen.length !== new Set(payslipIds).size)) throw new AppError('nothing_to_pay', 'There is nothing to pay in that');
  const min = rule(m.rules, MIN_BATCH);
  // D-20: a total must not show one person's pay (ADR-014 §6): without pay:read, at least `min` in a batch, leaving none or at least `min`.
  const left = unpaid.length - chosen.length;
  if (!ctx.can('pay:read') && (chosen.length < min || (left > 0 && left < min))) {
    throw new AppError('batch_too_small', `Pay at least ${min} payslips at a time, and leave none or at least ${min} unpaid`);
  }
  const total = roundMoney(sum(chosen.map((p) => p.net)));
  if (!dec(total).gt(0)) throw new AppError('nothing_to_pay', 'There is nothing to pay in that');
  const batchId = randomUUID();
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const posted = await postEntry(ctx, { kind: 'payroll_payment', businessDate: today(), source: { table: 'payroll_batches', id: batchId },
    lines: [{ account: { system: 'salaries_payable' }, debit: total }, { account: { id: accountId }, credit: total }] });
  await tx.insert(payrollBatches).values({ id: batchId, monthId: id, accountId, count: chosen.length, total, entryId: posted.id });
  await tx.update(payslips).set({ batchId }).where(inArray(payslips.id, chosen.map((p) => p.id)));
  if (chosen.length === unpaid.length) { await tx.update(payrollMonths).set({ status: 'paid' }).where(eq(payrollMonths.id, id)); await ctx.jobs.send(PAYSLIP_EMAIL, { monthId: id }); } // payslips go out once the month is paid (ADR-014 §9)
  return { id: batchId, count: chosen.length, total };
}

/** POST /payroll/months/:id/payments: whoever prepared or approved a month doesn't pay it. */
export const pay = (ctx: Ctx, input: In<typeof payMonth>): Promise<Out<typeof payMonth>> => record(ctx, input, async (m) => {
  const me = principalId(ctx.principal);
  if (m.preparers.includes(me) || m.approvers.includes(me)) throw new AppError('same_person', 'The person who prepared or approved a month can’t pay it');
});

/** Why the Owner can't pay this month their own way (RAD-278, ADR-014 §6), if so: only a month of one or two
 * payslips (and fewer than min_batch, which an admin may set lower), which they may have approved but never prepared. `count` is every payslip of it, paid or not. */
async function ownerRefusal(ctx: Ctx, m: Month, count: number): Promise<'owner_small_month' | 'same_person' | null> {
  const me = principalId(ctx.principal);
  if (count > OWNER_MOST || count >= rule(m.rules, MIN_BATCH) || (await roleOf(ctx, me)) !== 'owner') return 'owner_small_month';
  return m.preparers.includes(me) ? 'same_person' : null;
}

/** POST /payroll/months/:id/owner-payment: all that's left of a very small month. */
export const payAsOwner = (ctx: Ctx, input: In<typeof payMonthAsOwner>): Promise<Out<typeof payMonthAsOwner>> => record(ctx, input, async (m) => {
  const no = await ownerRefusal(ctx, m, (await payrollTx(ctx).select({ id: payslips.id }).from(payslips).where(eq(payslips.monthId, m.id))).length);
  if (no === 'same_person') throw new AppError('same_person', 'The person who prepared a month can’t pay it');
  if (no !== null) throw new AppError(no, `Only the Owner pays this way, and only a month of ${OWNER_MOST} payslips at most, fewer than ${rule(m.rules, MIN_BATCH)}`);
});

const guard = (ctx: Ctx) => {
  if (!['pay:read', 'pay:write', 'payroll:approve', 'payroll:pay'].some((k) => ctx.can(k))) throw new AppError('forbidden', 'You can’t see payroll');
};

/** GET /payroll/months: each month's count and total (not one person's pay). */
export async function months(ctx: Ctx): Promise<Out<typeof listPayrollMonths>> {
  guard(ctx);
  const tx = payrollTx(ctx);
  const sees = ctx.can('pay:read');
  const list = await tx.select().from(payrollMonths).orderBy(asc(payrollMonths.month));
  const slips = await tx.select({ monthId: payslips.monthId, net: payslips.net, batchId: payslips.batchId }).from(payslips);
  const waiting = await awaitingApproval(ctx, monthSpec, list.flatMap((m) => (m.status === 'open' ? [m.id] : [])));
  const leavers = sees ? await namesOf(ctx, list.flatMap((m) => (m.employeeId === null ? [] : [m.employeeId]))) : new Map<string, { name: string }>();
  const owners = new Set<string>();
  for (const m of list) {
    const mine = slips.filter((x) => x.monthId === m.id);
    if (m.status === 'approved' && mine.some((x) => x.batchId === null && dec(x.net).gt(0)) && (await ownerRefusal(ctx, m, mine.length)) === null) owners.add(m.id);
  }
  return { items: list.map((m) => {
    const mine = slips.filter((s) => s.monthId === m.id); const open = mine.filter((s) => s.batchId === null && dec(s.net).gt(0));
    return { id: m.id, month: m.month, kind: m.kind as 'regular', who: m.employeeId === null ? null : leavers.get(m.employeeId)?.name ?? null, status: m.status as 'open', count: mine.length, unpaidCount: open.length, waits: waiting.has(m.id), ownerMayPay: owners.has(m.id),
      // D-20: a total of fewer than min_batch payslips is one or two people's pay.
      total: sees || mine.length >= rule(m.rules, MIN_BATCH) ? roundMoney(sum(mine.map((s) => s.net))) : null,
      // The unpaid total beside the whole one would show what was paid: so neither side of it may be under the minimum.
      unpaidTotal: sees || ((open.length === 0 || open.length >= rule(m.rules, MIN_BATCH)) && (open.length === mine.length || mine.length - open.length >= rule(m.rules, MIN_BATCH)))
        ? roundMoney(sum(open.map((s) => s.net))) : null };
  }) };
}
