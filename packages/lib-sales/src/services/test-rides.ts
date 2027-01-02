// Test rides (M3-13, RAD-117; the architect's rulings): a lead the person may open takes a demo unit of ours out. Rides
// are records, not locks, so a unit's several rides a day all stand; each records its outcome once, when it's done.
import type { In, Out } from '@radcore/lib-common';
import { after, salesTx, testRides } from '@radcore/db/sales';
import { leadNames, leadOpens } from '@radcore/lib-crm';
import { AppError, type Ctx, cursorOf, found, insertOne, listScope, MOMENT_PAGE_KEY, pageRows } from '@radcore/lib-platform';
import { unitFor } from '@radcore/lib-stock';
import { and, asc, desc, eq, gte, lt } from 'drizzle-orm';
import type { listTestRides, recordTestRide, scheduleTestRide, TEST_RIDE_OUTCOMES } from '../contract.ts';
import { labelled } from './document-lines.ts';

type Outcome = (typeof TEST_RIDE_OUTCOMES)[number];

const row = { id: testRides.id, leadId: testRides.leadId, itemId: testRides.itemId, serialNo: testRides.serialNo,
  scheduledAt: testRides.scheduledAt, doneAt: testRides.doneAt, outcome: testRides.outcome, note: testRides.note };
const shown = <R extends { outcome: string | null; scheduledAt: string; doneAt: string | null }>(r: R) =>
  ({ ...r, outcome: r.outcome as Outcome | null, scheduledAt: new Date(r.scheduledAt).toISOString(),
    doneAt: r.doneAt === null ? null : new Date(r.doneAt).toISOString() });

/** GET /sales/test-rides (bookings:read): soonest first, a page at a time, the principal's own at `own` scope. */
export async function listTestRidesPage(ctx: Ctx, input: In<typeof listTestRides>): Promise<Out<typeof listTestRides>> {
  const key = cursorOf(MOMENT_PAGE_KEY, input.after);
  const f = input.filter;
  const now = new Date().toISOString();
  const [way, by] = f.when === 'past' ? ['desc' as const, desc] : ['asc' as const, asc];
  const rows = await salesTx(ctx).select(row).from(testRides).where(and(
    f.when === undefined ? undefined : f.when === 'past' ? lt(testRides.scheduledAt, now) : gte(testRides.scheduledAt, now),
    f.leadId === undefined ? undefined : eq(testRides.leadId, f.leadId),
    f.itemId === undefined ? undefined : eq(testRides.itemId, f.itemId),
    f.serialNo === undefined ? undefined : eq(testRides.serialNo, f.serialNo),
    listScope(ctx, 'bookings:read', testRides.createdBy),
    after([testRides.scheduledAt, testRides.id], key && [key.at, key.id], way),
  )).orderBy(by(testRides.scheduledAt), by(testRides.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ at: r.scheduledAt, id: r.id }));
  const leadsNamed = await leadNames(ctx, page.map((r) => r.leadId));
  return { items: (await labelled(ctx, page)).map((r) => ({ ...shown(r), leadName: leadsNamed.get(r.leadId)?.name ?? null,
    leadAt: leadsNamed.get(r.leadId)?.at ?? null })), next };
}

/** POST /sales/test-rides (bookings:write). */
export async function scheduleRide(ctx: Ctx, input: In<typeof scheduleTestRide>): Promise<Out<typeof scheduleTestRide>> {
  await leadOpens(ctx, input.leadId);
  const { unit } = await unitFor(ctx, input.itemId, input.serialNo);
  if (unit === null || unit.ownership !== 'ours' || unit.condition !== 'demo') {
    throw new AppError('not_demo', `${input.serialNo} isn’t one of our demo units`,
      [{ path: ['serialNo'], code: 'not_demo', message: 'Choose a demo unit' }]);
  }
  return insertOne(salesTx(ctx).insert(testRides).values({ leadId: input.leadId, itemId: input.itemId, serialNo: input.serialNo,
    scheduledAt: input.scheduledAt, note: input.note ?? null }).returning({ id: testRides.id }));
}

/** POST /sales/test-rides/:id/outcome (bookings:write): once, when it's done; before its time, only `cancelled`. */
export async function recordRide(ctx: Ctx, { id, outcome, note }: In<typeof recordTestRide>): Promise<Out<typeof recordTestRide>> {
  const tx = salesTx(ctx);
  const ride = await found(tx.select({ doneAt: testRides.doneAt, scheduledAt: testRides.scheduledAt, owner: testRides.createdBy }).from(testRides)
    .where(eq(testRides.id, id)).for('update'), 'There is no such test ride');
  ctx.see('bookings:write', { owner: ride.owner });
  if (ride.doneAt !== null) throw new AppError('wrong_status', 'This ride’s outcome is recorded already');
  const now = new Date();
  if (outcome !== 'cancelled' && new Date(ride.scheduledAt) > now) {
    throw new AppError('wrong_status', 'This ride hasn’t happened yet: it can only be cancelled');
  }
  await tx.update(testRides).set({ doneAt: now.toISOString(), outcome, ...(note === undefined ? {} : { note }) }).where(eq(testRides.id, id));
  return {};
}
