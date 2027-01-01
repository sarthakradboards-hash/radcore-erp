// A month's paid days are worked out here from the register (ADR-014 §6), so payroll reads the days as HR left them.
import { attendanceDays, employees, hrTx } from '@radcore/db/hr';
import { addDays, period } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { and, asc, eq, gt, gte, isNull, lte, or } from 'drizzle-orm';
import { holidaySet } from './attendance.ts';
import { weeklyOffs } from './time-off.ts';

/** The rules a month's paid days follow, copied onto the payroll month when it's first prepared (RC-013). */
export type DayRules = Readonly<{ weeklyOff: string; latesPerHalfDay: number; weeklyOffNeedsPresence: boolean }>;
export type PaidDays = { employeeId: string; code: string; name: string; halves: { day: string; halves: number }[] };

/**
 * Each active employee's paid halves of a day, for each day of the month from when they joined: present 2, half day 1,
 * leave 2 less its unpaid halves (half a day of leave: its half if paid, plus 1 if the other half is present or a half day), a holiday 2, a weekly off 2 when earned (a day present in the week before it, if the
 * rule says so), absent 0. A half day is taken off for every `latesPerHalfDay` late marks, from the month's last paid days.
 */
export async function paidDaysOf(ctx: Ctx, month: string, rules: DayRules, only?: { employeeId: string; through: string }): Promise<PaidDays[]> {
  const { start, end } = period(`${month}-01`);
  const tx = hrTx(ctx);
  const people = await tx.select({ id: employees.id, code: employees.code, name: employees.name, joinedOn: employees.joinedOn, exitOn: employees.exitOn }).from(employees)
    // A final settlement is one person, switched off by then, paid to their last day (ADR-014 §10). A regular month leaves out anyone whose
    // last day was before it (even one still switched on), and pays someone who leaves in it only to that day: the final is for the rest.
    // Someone already switched off who left after the month ended worked all of it, so they stay in.
    .where(only === undefined ? or(and(eq(employees.active, true), or(isNull(employees.exitOn), gte(employees.exitOn, start))), gt(employees.exitOn, end)) : eq(employees.id, only.employeeId)).orderBy(asc(employees.code));
  const rows = await tx.select().from(attendanceDays).where(and(gte(attendanceDays.day, addDays(start, -6)), lte(attendanceDays.day, end)));
  const off = await holidaySet(ctx, start, end);
  const isOff = await weeklyOffs(ctx, rules.weeklyOff, people.map((p) => p.id));
  const out: PaidDays[] = [];
  for (const p of people) {
    if (p.joinedOn !== null && p.joinedOn > end) continue;
    const mine = new Map(rows.filter((r) => r.employeeId === p.id).map((r) => [r.day, r]));
    // A day on paid leave counts as a day worked for the weekly off beside it.
    const present = (d: string) => { const r = mine.get(d); return r !== undefined && (['present', 'half_day'].includes(r.status) || (r.status === 'leave' && r.unpaidHalves < 2) || (r.leaveHalves === 1 && r.unpaidHalves < 1)); };
    const halves: { day: string; halves: number }[] = [];
    let lates = 0;
    for (let d = start; d <= (only !== undefined ? (only.through > end ? end : only.through) : p.exitOn !== null && p.exitOn < end ? p.exitOn : end); d = addDays(d, 1)) {
      if (p.joinedOn !== null && d < p.joinedOn) continue;
      const row = mine.get(d);
      // A half day of leave beside a worked half has no late mark (ADR-014 §4).
      if (row?.late === true && row.leaveHalves === 0) lates += 1;
      const status = row?.status ?? (off.has(d) ? 'holiday' : isOff(p.id, d) ? 'weekly_off' : 'absent');
      // Half a day of leave pays its own half if it's paid, and the worked half pays 1 when present or a half day, 0 when absent.
      const worth = row?.leaveHalves === 1 ? 1 - row.unpaidHalves + (status === 'present' || status === 'half_day' ? 1 : 0)
        : status === 'present' || status === 'holiday' ? 2 : status === 'half_day' ? 1
        : status === 'leave' ? 2 - (row?.unpaidHalves ?? 0)
        : status === 'weekly_off' ? (!rules.weeklyOffNeedsPresence || [1, 2, 3, 4, 5, 6].some((k) => present(addDays(d, -k))) ? 2 : 0) : 0;
      halves.push({ day: d, halves: worth });
    }
    let late = rules.latesPerHalfDay === 0 ? 0 : Math.floor(lates / rules.latesPerHalfDay);
    for (let i = halves.length - 1; i >= 0 && late > 0; i -= 1) {
      const h = halves[i];
      if (h === undefined || h.halves === 0) continue;
      const cut = Math.min(h.halves, late);
      h.halves -= cut;
      late -= cut;
    }
    out.push({ employeeId: p.id, code: p.code, name: p.name, halves });
  }
  return out;
}
