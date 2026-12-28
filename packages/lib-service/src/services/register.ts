// The job register (RAD-189, ADR-011 §11): every received job, open or closed, filtered, sorted and paged. It replaces
// the Excel sheet. The times come from the job's history (v_job_times), and days open and its band are worked out when
// read (§8), never stored. A technician sees only the jobs assigned to them, as on the queue.
import { after, jobs, notInNonEmpty, onIndiaDays, searchWords, serviceTx } from '@radcore/db/service';
import { vJobBills, vJobTimes } from '@radcore/db/views';
import { partyIdsNamed } from '@radcore/lib-accounts';
import { addDays, indiaDate, type In, type Out } from '@radcore/lib-common';
import {
  AppError, decodeCursor, isoMoment, listScope, momentKey, pageRows, principalsOf, sortedCursor, today, type Ctx,
} from '@radcore/lib-platform';
import { itemIdsNamed } from '@radcore/lib-stock';
import { and, asc, desc, eq, gt, inArray, isNotNull, lte, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { listJobRegister } from '../contract.ts';
import { rowsOf } from './jobs.ts';

type Band = NonNullable<In<typeof listJobRegister>['filter']['band']>;
export const FINAL = ['handed_back', 'returned', 'cancelled'];
// Each sortable column, and its page key's own schema.
const SORTS = {
  receivedAt: { column: vJobTimes.receivedAt, value: momentKey() },
  status: { column: jobs.status, value: z.string().max(20) },
  warranty: { column: jobs.warranty, value: z.string().max(20) },
} as const;

export const days = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const bandOf = (n: number): Band => (n <= 7 ? 'green' : n <= 14 ? 'amber' : 'red');
/** The dates a band came in on, as of today: green 0 to 7 days ago, amber 8 to 14, red 15 or more. */
const BANDS = { green: [0, 7], amber: [8, 14], red: [15, null] } as const;

/** GET /jobs/register (jobs:read, at the person's scope). */
export async function jobRegister(ctx: Ctx, input: In<typeof listJobRegister>): Promise<Out<typeof listJobRegister>> {
  // The bill's payment is the workshop's money, seen with jobs:reports (the register's export has the same key).
  if (input.filter.payment !== undefined && !ctx.can('jobs:reports')) throw new AppError('forbidden', 'The payment filter is for those who see the workshop’s money');
  const sort = input.sort ?? { column: 'receivedAt', desc: true };
  const { column, value } = SORTS[sort.column];
  const key = input.after === undefined ? undefined : decodeCursor(sortedCursor(sort, value), input.after);
  const f = input.filter;
  const on = today();
  // A band is only an open job's: the dates it came in on, counted back from today.
  const band = f.band === undefined ? undefined : BANDS[f.band];
  const came = band === undefined ? { from: f.from, to: f.to } : {
    from: [f.from, band[1] === null ? undefined : addDays(on, -band[1])].filter((d) => d !== undefined).toSorted().at(-1),
    to: [f.to, addDays(on, -band[0])].filter((d) => d !== undefined).toSorted()[0],
  };
  const state: SQL | undefined = f.band !== undefined || f.state === 'open' ? notInNonEmpty(jobs.status, FINAL) : f.state === 'closed' ? inArray(jobs.status, FINAL) : undefined;
  const tx = serviceTx(ctx);
  // The search also finds a customer by name, whole text.
  const named = f.search === undefined || f.search.trim() === '' ? [] : await partyIdsNamed(ctx, f.search);
  // The search also finds a job by its catalog model's name, whole text.
  const models = f.search === undefined || f.search.trim() === '' ? [] : await itemIdsNamed(ctx, f.search);
  const rows = await tx.select({ job: jobs, receivedAt: vJobTimes.receivedAt, closedAt: vJobTimes.closedAt, sortValue: column }).from(jobs)
    .innerJoin(vJobTimes, eq(vJobTimes.jobId, jobs.id)).leftJoin(vJobBills, eq(vJobBills.jobId, jobs.id))
    .where(and(
      listScope(ctx, 'jobs:read', jobs.technicianId), state,
      or(searchWords([jobs.number, jobs.serialNo, jobs.modelText, jobs.issue], f.search), named.length === 0 ? undefined : inArray(jobs.partyId, named), models.length === 0 ? undefined : inArray(jobs.itemId, models)),
      f.technician === undefined ? undefined : eq(jobs.technicianId, `user:${f.technician}`),
      f.warranty === undefined ? undefined : eq(jobs.warranty, f.warranty),
      f.partyId === undefined ? undefined : eq(jobs.partyId, f.partyId),
      f.payment === undefined ? undefined : f.payment === 'unpaid' ? gt(vJobBills.unpaid, '0') : and(isNotNull(vJobBills.invoiceId), lte(vJobBills.unpaid, '0')),
      onIndiaDays(vJobTimes.receivedAt, came),
      after([column, jobs.id], key && [key.value, key.id], sort.desc ? 'desc' : 'asc'),
    ))
    .orderBy(...(sort.desc ? [desc(column), desc(jobs.id)] : [asc(column), asc(jobs.id)]))
    .limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ column: sort.column, desc: sort.desc, value: String(r.sortValue), id: r.job.id }));
  return { items: await registerItems(ctx, page), next };
}

type Timed = { job: typeof jobs.$inferSelect; receivedAt: string | null; closedAt: string | null };

/** A job's register row: its list columns, times, days open (to today while open) and band, and its technician by name. */
export async function registerItems(ctx: Ctx, page: readonly Timed[]): Promise<Out<typeof listJobRegister>['items']> {
  const on = today();
  const base = await rowsOf(ctx, page.map((r) => r.job));
  const who = await principalsOf(ctx, page.flatMap((r) => (r.job.technicianId === null ? [] : [r.job.technicianId])));
  return base.map((b, i) => {
    const r = page[i];
    if (r === undefined || r.receivedAt === null) throw new Error('registerItems: a row lost its times');
    const received = isoMoment(r.receivedAt);
    const closed = r.closedAt === null ? null : isoMoment(r.closedAt);
    const n = days(indiaDate(received), closed === null ? on : indiaDate(closed));
    return { ...b, receivedAt: received, closedAt: closed, daysOpen: n, band: closed === null ? bandOf(n) : null,
      technician: r.job.technicianId === null ? null : who(r.job.technicianId) };
  });
}
