// The service dashboard's figures (RAD-189, ADR-011 §11): counts and lists read from the jobs and their history, at the
// person's scope. Days open and turnaround are worked out when read (§8). No money and no deadlines yet: they come with the
// hand-back bill (W8) and the clocks (W7).
// shortcut: the open jobs and the last 8 weeks' jobs are read whole and counted here; a workshop's open jobs number in the
// hundreds. Count in the database (a view) if a shop ever holds tens of thousands open.
import { jobs, notInNonEmpty, onIndiaDays, productTypes, serviceTx } from '@radcore/db/service';
import { vJobTimes } from '@radcore/db/views';
import { addDays, dec, indiaDate, type Out } from '@radcore/lib-common';
import { isoMoment, listScope, principalsOf, today, type Ctx } from '@radcore/lib-platform';
import { and, eq, inArray } from 'drizzle-orm';
import type { getJobDashboard } from '../contract.ts';
import { days, FINAL, registerItems } from './register.ts';

const STAGES = ['diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready'] as const;
type Stage = (typeof STAGES)[number];
const LIST_SIZE = 20;

/** The Monday on or before a date. */
const monday = (date: string): string => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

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
  const handed = await tx.select({ technicianId: jobs.technicianId, receivedAt: vJobTimes.receivedAt, closedAt: vJobTimes.closedAt })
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
  const oldest = open.toSorted((a, b) => (a.receivedAt ?? '').localeCompare(b.receivedAt ?? ''));
  return {
    tiles: { open: open.length, quotes: open.filter((r) => r.job.status === 'quote').length, oldestDays: oldest[0] === undefined ? null : ageOf(oldest[0]) },
    weeks, stages,
    types: [...byType].map(([name, n]) => ({ name, n })).toSorted((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    technicians: ids.map((id) => {
      const mine = handed.filter((r) => r.technicianId === id);
      const total = mine.reduce((sum, r) => sum + days(day(r.receivedAt), day(r.closedAt)), 0);
      return { technician: who(id), handedBack: mine.length, averageDays: dec(String(total)).div(String(mine.length)).toDecimalPlaces(1).toNumber() };
    }).toSorted((a, b) => b.handedBack - a.handedBack),
    quotes: await registerItems(ctx, oldest.filter((r) => r.job.status === 'quote').slice(0, LIST_SIZE)),
    old: await registerItems(ctx, oldest.filter((r) => ageOf(r) >= 8).slice(0, LIST_SIZE)),
  };
}
