// RAD-189 (M6-W10; ADR-011 §11) on a real PostgreSQL, as the runtime login: the job register lists received jobs, newest
// first, filtered by search, open or closed, warranty, the dates they came in and their days open; sorted and paged by
// a cursor; and a technician sees only their own jobs. Each test makes its own model and customer.
import { randomBytes, randomUUID } from 'node:crypto';
import { addDays, percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { type Ctx, type Principal, today } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { jobDashboard, jobRegister, takeIn } from '@radcore/lib-service';
import { getJobDashboard, listJobRegister } from '@radcore/lib-service/contract';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const mobile = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;

it('refuses a sort it does not list, and the register answers no price or contact', () => {
  expect(listJobRegister.input.safeParse({ filter: {}, limit: 10, sort: { column: 'phone', desc: false } }).success).toBe(false);
  expect(Object.keys(listJobRegister.output.shape.items.element.shape).join(' ')).not.toMatch(/price|rate|amount|paid|balance|phone|email/i);
});

describe.skipIf(!url || !superUrl)('the job register', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const desk = person(['jobs:read', 'jobs:intake', 'jobs:warranty']);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = desk) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const one = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) => (await su.query<T>(text, values)).rows[0];
  const system = (sql: string) => `with p as (select set_config('app.principal', 'system:test', true)) ${sql}`;
  const file = async (kind: 'job_photo' | 'job_signature') => (await one<{ id: string }>(system(`insert into radcore.files (kind, store_key, filename,
    content_type, size, status) select $1, $2, 'f.png', 'image/png', 2048, 'ready' from p returning id`), [kind, `${kind}/${randomUUID()}`]))?.id ?? '';

  /** Three jobs of one model for one customer: the first non-warranty, the second under warranty, the third closed. */
  async function jobsOfOne() {
    const modelName = `Unicycle ${tag()}`;
    const itemId = await run(async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      return (await addItem(ctx, { sku: `W-${randomBytes(8).toString('hex').toUpperCase()}`, name: modelName, categoryId, hsn, unit: 'NOS',
        barcode: null, serialised: true, hasChassis: false })).id;
    }, person(['items:write', 'gst:write']));
    const type = await one<{ id: string }>(system('insert into radcore.product_types (name) select $1 from p returning id'), [`Unicycle ${tag()}`]);
    await su.query(system('insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, 12 from p'), [itemId, type?.id]);
    const phone = mobile();
    const who = `Asha ${tag()}`;
    const make = async (serial: string, warranty: 'warranty' | 'non_warranty', partyId: string | null) => run(async (ctx) => takeIn(ctx, {
      partyId, customer: partyId === null ? { phone, name: who, email: null, pincode: '411001', city: 'Pune' } : null,
      itemId, modelText: null, productTypeId: null, serialNo: serial, colour: null, issue: `Won’t start ${serial}`, note: null, itemsLeft: [],
      warranty, warrantyReason: warranty === 'warranty' ? 'Goodwill' : null,
      photoIds: [], customerSignatureId: await file('job_signature'), receiverSignatureId: await file('job_signature') }));
    const a = await make(`SN-${tag()}`, 'non_warranty', null);
    const party = (await one<{ party_id: string }>('select party_id from radcore.jobs where id = $1', [a.id]))?.party_id ?? '';
    const b = await make(`SN-${tag()}`, 'warranty', party);
    const c = await make(`SN-${tag()}`, 'non_warranty', party);
    // The third was handed back: its history ends in handed_back and so does the job.
    await su.query(system(`insert into radcore.job_events (job_id, from_status, to_status) select $1, 'diagnosis', 'handed_back' from p`), [c.id]);
    await su.query(system(`update radcore.jobs set status = 'handed_back', outcome = 'repaired' where id = $1 and (select 1 from p) = 1`), [c.id]);
    return { a, b, c, who, modelName, party };
  }
  const list = (filter: object, extra: object = {}, as: Principal = desk) => run((ctx) => jobRegister(ctx,
    listJobRegister.input.parse({ filter, limit: 50, ...extra })), as);

  it('lists received jobs newest first, and narrows by search, open or closed, warranty and the dates they came in', async () => {
    const { a, b, c, who, modelName } = await jobsOfOne();
    const mine = (r: Awaited<ReturnType<typeof list>>) => r.items.filter((j) => [a.id, b.id, c.id].includes(j.id));
    // The catalog model's name finds all three, though no job has the model typed.
    expect(mine(await list({ search: modelName })).map((j) => j.id).toSorted()).toEqual([a.id, b.id, c.id].toSorted());
    const everything = mine(await list({ search: a.number }));
    expect(everything.map((j) => j.number)).toEqual([a.number]);
    const all = await list({}, {}, desk);
    expect(mine(all).map((j) => j.number)).toEqual([c.number, b.number, a.number]);
    expect(mine(all).find((j) => j.id === c.id)).toMatchObject({ status: 'handed_back', band: null, daysOpen: 0 });
    expect(mine(all).find((j) => j.id === a.id)).toMatchObject({ status: 'diagnosis', band: 'green', closedAt: null, customer: who });
    expect(mine(await list({ state: 'open' })).map((j) => j.id).toSorted()).toEqual([a.id, b.id].toSorted());
    expect(mine(await list({ state: 'closed' })).map((j) => j.id)).toEqual([c.id]);
    expect(mine(await list({ warranty: 'warranty' })).map((j) => j.id)).toEqual([b.id]);
    const day = today();
    expect(mine(await list({ from: day, to: day }))).toHaveLength(3);
    expect(mine(await list({ from: addDays(day, 1) }))).toHaveLength(0);
    // Days open: a fresh job is green; no job of today is amber or red.
    expect(mine(await list({ band: 'green' })).map((j) => j.id).toSorted()).toEqual([a.id, b.id].toSorted());
    expect(mine(await list({ band: 'amber' }))).toHaveLength(0);
    expect(mine(await list({ band: 'red' }))).toHaveLength(0);
  });

  it('finds a job by its customer’s name too, and lists one customer’s jobs', async () => {
    const { a, b, c, who, party } = await jobsOfOne();
    expect((await list({ partyId: party })).items.map((j) => j.id).toSorted()).toEqual([a.id, b.id, c.id].toSorted());
    expect((await list({ partyId: randomUUID() })).items).toEqual([]);
    expect((await list({ search: who })).items.map((j) => j.id).toSorted()).toEqual([a.id, b.id, c.id].toSorted());
    expect((await list({ search: `${who} nobody` })).items).toEqual([]);
  });

  it('pages by received time, newest first and oldest first, two pages, with no row repeated or skipped', async () => {
    const { a, b, c, who } = await jobsOfOne();
    for (const desc of [true, false]) {
      const sort = { column: 'receivedAt' as const, desc };
      const filter = { search: who };
      const first = await list(filter, { limit: 2, sort });
      expect(first.next).not.toBeNull();
      const second = await list(filter, { limit: 2, sort, after: first.next ?? '' });
      expect(second.next).toBeNull();
      expect([...first.items, ...second.items].map((j) => j.id)).toEqual(desc ? [c.id, b.id, a.id] : [a.id, b.id, c.id]);
    }
  });

  it('sorts by status either way and pages with a cursor that does not repeat or skip a row', async () => {
    const { a, b, c } = await jobsOfOne();
    const ids = [a.id, b.id, c.id];
    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await list({ search: 'Won’t start' }, { limit: 1, sort: { column: 'status', desc: true }, ...(after === undefined ? {} : { after }) });
      seen.push(...page.items.map((j) => j.id));
      after = page.next ?? undefined;
    } while (after !== undefined && seen.length < 100);
    expect(seen.filter((id) => ids.includes(id)).toSorted()).toEqual(ids.toSorted());
    expect(new Set(seen).size).toBe(seen.length);
    const asc = await list({ search: 'Won’t start' }, { sort: { column: 'status', desc: false } });
    expect(asc.items.map((j) => j.status)).toEqual(asc.items.map((j) => j.status).toSorted());
  });

  it('counts the workshop for the dashboard: open jobs, the weeks, the stages and the oldest first', async () => {
    const { a, b } = await jobsOfOne();
    // The reply is parsed as the wire sends it.
    const d = getJobDashboard.output.parse(await run(jobDashboard));
    expect(d.tiles.open).toBeGreaterThanOrEqual(2);
    expect(d.tiles.oldestDays).toBeGreaterThanOrEqual(0);
    expect(d.weeks).toHaveLength(8);
    expect(d.weeks.at(-1)).toMatchObject({ received: expect.any(Number) });
    expect(d.weeks.at(-1)?.received).toBeGreaterThanOrEqual(3);
    expect(d.weeks.at(-1)?.handedBack).toBeGreaterThanOrEqual(1);
    expect(d.stages.find((x) => x.status === 'diagnosis')?.n).toBeGreaterThanOrEqual(2);
    expect(d.types.reduce((n, x) => n + x.n, 0)).toBe(d.tiles.open);
    // Two jobs a week-day apart sit in weeks that start on a Monday.
    expect(new Set(d.weeks.map((w) => new Date(`${w.weekStart}T00:00:00Z`).getUTCDay()))).toEqual(new Set([1]));
    expect(d.quotes.every((j) => j.status === 'quote')).toBe(true);
    expect(d.old.every((j) => j.daysOpen >= 8)).toBe(true);
    // A technician with no jobs of their own sees none counted; theirs once assigned.
    const tech = person(['jobs:read'], ['jobs:read']);
    expect((await run(jobDashboard, tech)).tiles.open).toBe(0);
    await su.query(system('update radcore.jobs set technician_id = $2 where id = $1 and (select 1 from p) = 1'), [a.id, `user:${tech.kind === 'user' ? tech.userId : ''}`]);
    expect((await run(jobDashboard, tech)).tiles).toMatchObject({ open: 1, quotes: 0 });
    expect(b.id).not.toBe(a.id);
  });

  it('counts the deadlines for the dashboard: the overdue, the alerts, and a technician’s turnaround breaches', async () => {
    const { a, c } = await jobsOfOne();
    const head = person(['jobs:read', 'jobs:reports']);
    // `a` was received 30 days ago, so it is long past its diagnosis deadline; `c` was received 30 days ago and ready a day ago.
    // The append-only history's stamp is moved under the replica role, as the intake test does.
    await su.query('set session_replication_role = replica');
    try {
      await su.query("update radcore.job_events set created_at = now() - interval '30 days' where job_id = any($1) and to_status = 'diagnosis'", [[a.id, c.id]]);
    } finally {
      await su.query('set session_replication_role = origin');
    }
    await su.query(system(`insert into radcore.job_events (job_id, from_status, to_status, created_at) select $1, 'diagnosis', 'ready', now() - interval '1 day' from p`), [c.id]);
    await su.query(system('update radcore.jobs set technician_id = $2 where id = $1 and (select 1 from p) = 1'), [c.id, `user:${head.kind === 'user' ? head.userId : ''}`]);
    const d = getJobDashboard.output.parse(await run(jobDashboard, head));
    expect(d.tiles.overdue).toBeGreaterThanOrEqual(1);
    expect(d.alerts.find((x) => x.id === a.id)?.clock.state).toBe('overdue');
    expect(d.alerts.map((x) => x.clock.leftMs)).toEqual(d.alerts.map((x) => x.clock.leftMs).toSorted((x, y) => x - y));
    const mine = d.technicians.find((x) => x.technician.id === (head.kind === 'user' ? head.userId : ''));
    expect(mine).toMatchObject({ handedBack: 1, late: 1, onTimePercent: 0 });
    // The technicians' figures are for jobs:reports: a holder of jobs:read alone gets none, though the counts stay.
    const desk = getJobDashboard.output.parse(await run(jobDashboard));
    expect(desk.technicians).toEqual([]);
    expect(desk.tiles.overdue).toBeGreaterThanOrEqual(1);
  });

  it('shows a technician only the jobs assigned to them', async () => {
    const { a } = await jobsOfOne();
    const tech = person(['jobs:read'], ['jobs:read']);
    expect((await list({ search: a.number }, {}, tech)).items).toEqual([]);
    await su.query(system('update radcore.jobs set technician_id = $2 where id = $1 and (select 1 from p) = 1'), [a.id, `user:${tech.kind === 'user' ? tech.userId : ''}`]);
    expect((await list({ search: a.number }, {}, tech)).items.map((j) => j.id)).toEqual([a.id]);
  });
});
