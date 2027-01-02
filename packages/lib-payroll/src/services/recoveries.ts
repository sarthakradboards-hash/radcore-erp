// What salary advances a payroll month takes back (ADR-014 §6).
import { payrollMonths, payrollTx, payslips, salaryAdvances } from '@radcore/db/payroll';
import { dec, roundMoney, sum } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { and, asc, eq, inArray, lte, ne } from 'drizzle-orm';

/**
 * What each person's advances recover this month: each advance's per-month amount, up to what's left of it, first given
 * first. What's left comes from what any other prepared month already recovers, taken off the oldest advances first, so an
 * instalment is never taken twice by two months open at once. A final (`leaving`, its month) takes all of it, and doesn't count
 * an open regular month from its month on: that month still holds the leaver's old slip, which running it again zeroes.
 */
export async function recoveries(ctx: Ctx, ids: readonly string[], monthId: string, end: string, leaving: string | undefined): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const tx = payrollTx(ctx);
  const given = await tx.select().from(salaryAdvances).where(and(inArray(salaryAdvances.employeeId, [...ids]), leaving !== undefined ? undefined : lte(salaryAdvances.givenOn, end)))
    .orderBy(asc(salaryAdvances.givenOn), asc(salaryAdvances.id));
  if (given.length === 0) return out;
  const counted = await tx.select({ employeeId: payslips.employeeId, back: payslips.advanceRecovered, month: payrollMonths.month, status: payrollMonths.status, final: payrollMonths.employeeId }).from(payslips)
    .innerJoin(payrollMonths, eq(payrollMonths.id, payslips.monthId))
    .where(and(inArray(payslips.employeeId, [...ids]), ne(payrollMonths.id, monthId)));
  const earlier = leaving === undefined ? counted : counted.filter((e) => !(e.status === 'open' && e.final === null && e.month >= leaving));
  for (const id of new Set(given.map((g) => g.employeeId))) {
    let back = sum(earlier.filter((e) => e.employeeId === id).map((e) => e.back));
    let take = dec('0');
    for (const a of given.filter((g) => g.employeeId === id)) {
      const owed = dec(a.amount).minus(back.gt(a.amount) ? dec(a.amount) : back);
      back = back.minus(back.gt(a.amount) ? dec(a.amount) : back);
      take = take.plus(leaving !== undefined || owed.lt(a.perMonth) ? owed : dec(a.perMonth));
    }
    out.set(id, roundMoney(take));
  }
  return out;
}
