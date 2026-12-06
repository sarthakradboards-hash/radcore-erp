// The service dashboard's figures (RAD-189, ADR-011 §11): counts and lists read from the jobs and their history, at the
// person's scope. Days open, deadlines and turnaround are worked out when read (§8). No money yet: it comes with the
// hand-back bill (W8).
// shortcut: the open jobs and the last 8 weeks' jobs are read whole and counted here; a workshop's open jobs number in the
// hundreds. Count in the database (a view) if a shop ever holds tens of thousands open.
import { estimateLines, estimates, jobs, notInNonEmpty, onIndiaDays, productTypes, serviceTx } from '@radcore/db/service';
import { vJobBills, vJobTimes } from '@radcore/db/views';
import { addDays, dec, indiaDate, type In, moneyString, type Out, roundMoney } from '@radcore/lib-common';
import { AppError, isoMoment, listScope, principalsOf, today, type Ctx } from '@radcore/lib-platform';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import { DASHBOARD_LIST_SIZE as LIST_SIZE, type getJobDashboard, type getJobRevenue } from '../contract.ts';
import { clocksOf } from './jobs.ts';
import { days, FINAL, registerItems } from './register.ts';

const STAGES = ['diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready'] as const;
type Stage = (typeof STAGES)[number];
const byLeft = <T extends { clock: { leftMs: number } }>(a: T, b: T) => a.clock.leftMs - b.clock.leftMs;

/** The Monday on or before a date. */
const monday = (date: string): string => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

/** The money, for the one who holds jobs:reports: the open jobs' approved estimates before GST, and what is owed on bills. */
async function moneyOf(ctx: Ctx, openIds: readonly string[]): Promise<NonNullable<Out<typeof getJobDashboard>['money']>> {
  const tx = serviceTx(ctx);
  const lines = openIds.length === 0 ? [] : await tx.select({ qty: estimateLines.quantity, rate: estimateLines.rate }).from(estimateLines)
    .innerJoin(estimates, eq(estimates.id, estimateLines.estimateId)).where(and(eq(estimates.status, 'approved'), inArray(estimates.jobId, [...openIds])));
  const pending = lines.reduce((sum, l) => sum.plus(dec(l.rate).times(String(l.qty))), dec('0'));
  const owing = await tx.select({ job: jobs, receivedAt: vJobTimes.receivedAt, closedAt: vJobTimes.closedAt, total: vJobBills.total, unpaid: vJobBills.unpaid }).from(jobs)
    .innerJoin(vJobTimes, eq(vJobTimes.jobId, jobs.id)).innerJoin(vJobBills, eq(vJobBills.jobId, jobs.id)).where(and(gt(vJobBills.unpaid, '0'), listScope(ctx, 'jobs:read', jobs.technicianId)))
    .orderBy(desc(vJobBills.unpaid));
  const page = owing.slice(0, LIST_SIZE);
  const items = await registerItems(ctx, page);
  return { pending: moneyString().parse(roundMoney(pending)), owed: moneyString().parse(roundMoney(owing.reduce((s, r) => s.plus(dec(r.unpaid ?? '0')), dec('0')))),
    unpaid: items.map((item, i) => ({ ...item, billed: moneyString().parse(roundMoney(dec(page[i]?.total ?? '0'))), owed: moneyString().parse(roundMoney(dec(page[i]?.unpaid ?? '0'))) })) };
}

/** GET /jobs/revenue (jobs:reports): the jobs handed back in the days asked, what they were billed before GST, three ways. */
export async function jobRevenue(ctx: Ctx, input: In<typeof getJobRevenue>): Promise<Out<typeof getJobRevenue>> {
  // The money is the report keys' own, at every technician's jobs; the route's key says so, and so does the function.
  if (!ctx.can('jobs:reports')) throw new AppError('not_found', 'There is no such report');
  const to = input.to ?? today();
  const from = input.from ?? addDays(to, -29);
  const rows = await serviceTx(ctx).select({ technicianId: jobs.technicianId, taxable: vJobBills.taxable, model: vJobBills.model, category: vJobBills.category }).from(jobs)
    .innerJoin(vJobTimes, eq(vJobTimes.jobId, jobs.id)).innerJoin(vJobBills, eq(vJobBills.jobId, jobs.id)).where(onIndiaDays(vJobTimes.closedAt, { from, to }));
  const who = await principalsOf(ctx, [...new Set(rows.flatMap((r) => (r.technicianId === null ? [] : [r.technicianId])))]);
  const group = (name: (r: (typeof rows)[number]) => string) => {
    const by = new Map<string, { jobs: number; revenue: ReturnType<typeof dec> }>();
    for (const r of rows) {
      const g = by.get(name(r)) ?? { jobs: 0, revenue: dec('0') };
      by.set(name(r), { jobs: g.jobs + 1, revenue: g.revenue.plus(dec(r.taxable ?? '0')) });
    }
    return [...by].map(([n, g]) => ({ name: n, jobs: g.jobs, revenue: moneyString().parse(roundMoney(g.revenue)) }))
      .toSorted((a, b) => dec(b.revenue).comparedTo(dec(a.revenue)) || a.name.localeCompare(b.name));
  };
  return { from, to, total: moneyString().parse(roundMoney(rows.reduce((s, r) => s.plus(dec(r.taxable ?? '0')), dec('0')))),
    technicians: group((r) => (r.technicianId === null ? '' : who(r.technicianId).displayName ?? '')), models: group((r) => r.model ?? ''), categories: group((r) => r.category ?? '') };
}

/** GET /jobs/dashboard (jobs:read, at the person's scope). */
export async function jobDashboard(ctx: Ctx): Promise<Out<typeof getJobDashboard>> {
  const tx = serviceTx(ctx);
  const on = today();
  const scope = listScope(ctx, 'jobs:read', jobs.technicianId);
  const firstWeek = addDays(monday(on), -49);
  const open = await tx.select({ job: jobs, receivedAt: vJobTimes.receivedAt, closedAt: vJobTimes.closedAt }).from(jobs)
    .innerJoin(vJobTimes, eq(vJobTimes.jobId, jobs.id)).where(and(scope, notInNonEmpty(jobs.status, FINAL)));
  const recent = await tx.select({ status: jobs.status, technicianId: jobs.technicianId, receivedAt: vJobTimes.receivedAt, closedAt: vJobTimes.closedAt })
    .from(jobs).innerJoin(vJobTimes, eq(vJobTimes.jobId, jobs.id))
    .where(and(scope, onIndiaDays(vJobTimes.receivedAt, { from: firstWeek })));
  const handed = await tx.select({ id: jobs.id, technicianId: jobs.technicianId, receivedAt: vJobTimes.receivedAt, closedAt: vJobTimes.closedAt })
    .from(jobs).innerJoin(vJobTimes, eq(vJobTimes.jobId, jobs.id))
    .where(and(scope, eq(jobs.status, 'handed_back'), onIndiaDays(vJobTimes.closedAt, { from: firstWeek })));
  const day = (moment: string | null): string => indiaDate(isoMoment(moment ?? ''));
  const ageOf = (r: { receivedAt: string | null }) => days(day(r.receivedAt), on);

  const weeks = Array.from({ length: 8 }, (_, i) => addDays(firstWeek, 7 * i)).map((weekStart) => {
    const inWeek = (moment: string | null) => { const d = day(moment); return d >= weekStart && d < addDays(weekStart, 7); };
    return { weekStart, received: recent.filter((r) => inWeek(r.receivedAt)).length, handedBack: handed.filter((r) => inWeek(r.closedAt)).length };
  });
  const stages = STAGES.map((status: Stage) => ({ status, n: open.filter((r) => r.job.status === status).length }));
  const typeNames = new Map((await tx.select({ id: productTypes.id, name: productTypes.name }).from(productTypes)
    .where(inArray(productTypes.id, [...new Set(open.map((r) => r.job.productTypeId).filter((id) => id !== null))]))).map((t) => [t.id, t.name]));
  const byType = new Map<string, number>();
  for (const r of open) byType.set(typeNames.get(r.job.productTypeId ?? '') ?? '', (byType.get(typeNames.get(r.job.productTypeId ?? '') ?? '') ?? 0) + 1);
  const ids = [...new Set(handed.flatMap((r) => (r.technicianId === null ? [] : [r.technicianId])))];
  const who = await principalsOf(ctx, ids);
  // Deadlines: the open jobs' clocks, and the handed-back jobs' turnaround against their deadlines (for the technicians).
  const clocks = await clocksOf(ctx, open.map((r) => r.job));
  const late = open.flatMap((r, i) => { const clock = clocks[i]?.clock; return clock === null || clock === undefined ? [] : [{ r, clock }]; })
    .filter((x) => x.clock.state === 'overdue' || x.clock.state === 'at_risk').toSorted(byLeft).slice(0, LIST_SIZE);
  const alerts = (await registerItems(ctx, late.map((x) => x.r))).map((item, i) => ({ ...item, clock: late[i]?.clock ?? null }))
    .flatMap((item) => (item.clock === null ? [] : [{ ...item, clock: item.clock }]));
  const tats = new Map((await clocksOf(ctx, handed)).map((c, i) => [handed[i]?.id ?? '', c.tat]));
  const oldest = open.toSorted((a, b) => (a.receivedAt ?? '').localeCompare(b.receivedAt ?? ''));
  return {
    tiles: { open: open.length, quotes: open.filter((r) => r.job.status === 'quote').length, oldestDays: oldest[0] === undefined ? null : ageOf(oldest[0]),
      overdue: clocks.filter((c) => c.clock?.state === 'overdue').length },
    weeks, stages,
    types: [...byType].map(([name, n]) => ({ name, n })).toSorted((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    // The technicians' performance is the service head's to see (jobs:reports), not every holder of jobs:read.
    technicians: !ctx.can('jobs:reports') ? [] : ids.map((id) => {
      const mine = handed.filter((r) => r.technicianId === id);
      const measured = mine.flatMap((r) => tats.get(r.id) ?? []);
      const total = mine.reduce((sum, r) => sum + days(day(r.receivedAt), day(r.closedAt)), 0);
      return { technician: who(id), handedBack: mine.length, averageDays: dec(String(total)).div(String(mine.length)).toDecimalPlaces(1).toNumber(), late: measured.filter((m) => !m.onTime).length,
        onTimePercent: measured.length === 0 ? null : dec(String(measured.filter((m) => m.onTime).length)).times('100').div(String(measured.length)).toDecimalPlaces(0).toNumber() };
    }).toSorted((a, b) => b.handedBack - a.handedBack),
    quotes: await registerItems(ctx, oldest.filter((r) => r.job.status === 'quote').slice(0, LIST_SIZE)),
    old: await registerItems(ctx, oldest.filter((r) => ageOf(r) >= 8).slice(0, LIST_SIZE)), alerts,
    money: ctx.can('jobs:reports') ? await moneyOf(ctx, open.map((r) => r.job.id)) : null,
  };
}
