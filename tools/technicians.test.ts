// RAD-182 (M6-W3; ADR-011 §5, §9) on a real PostgreSQL, as the runtime login: a received job goes round robin to the
// technicians set up for its product type, or waits unassigned; a technician is removed only with no open job; a
// reassignment needs a reason and is flagged outside the rules; the new-job alarm rings until "Got it" and moves with
// the job; a technician reads only their own jobs, and no answer of theirs holds a price, payment or contact.
import { randomBytes, randomUUID } from 'node:crypto';
import { percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, myNotificationsPage, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { dropTechnician, jobAlarm, jobById, jobPhotoLink, jobQueue, jobSeen, jobSignatureLink, reassign, setTechnician, takeIn, technicianSetup } from '@radcore/lib-service';
import { ackJobAlarm, getJob, getJobAlarm, getJobQueue, getTechnicians, reassignJob } from '@radcore/lib-service/contract';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const mobile = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;

it('gives a technician no price, payment or contact in any answer (ADR-011 §5)', () => {
  const fields = (s: { shape: object }) => Object.keys(s.shape).join(' ');
  for (const c of [getJob, getJobQueue, getJobAlarm, getTechnicians, ackJobAlarm, reassignJob]) {
    expect(fields(c.output)).not.toMatch(/price|rate|amount|paid|balance|phone|email/i);
  }
});

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the technician tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('technicians and the job alarm', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const as = <T>(p: Principal, fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, p, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const one = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) => (await su.query<T>(text, values)).rows[0];
  const head: Principal = { kind: 'user', userId: randomUUID(), permissions: ['jobs:read', 'jobs:intake', 'jobs:assign', 'jobs:work'], ownScope: [] };
  const tech = (userId: string): Principal => ({ kind: 'user', userId, permissions: ['jobs:read', 'jobs:work'], ownScope: ['jobs:read', 'jobs:work'] });
  const file = async (kind: 'job_photo' | 'job_signature') => (await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
    insert into radcore.files (kind, store_key, filename, content_type, size, status) select $1, $2, 'f.png', 'image/png', 2048, 'ready'
    from p returning id`, [kind, `${kind}/${randomUUID()}`]))?.id ?? '';
  /** A technician-role user, active, so their role works jobs. */
  const user = async (role = 'technician') => (await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
    insert into radcore.users (email, display_name, role, status, password_hash) select $1, $2, $3, 'active', 'x' from p returning id`,
  [`${tag()}@example.test`, `Tech ${tag()}`, role]))?.id ?? '';

  /** A product type with a model, and a way to take a job in for it. */
  async function setup() {
    const itemId = await as({ kind: 'user', userId: randomUUID(), permissions: ['items:write', 'gst:write'], ownScope: [] }, async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      return (await addItem(ctx, { sku: `W-${randomBytes(8).toString('hex').toUpperCase()}`, name: `Scooter ${tag()}`, categoryId, hsn, unit: 'NOS',
        barcode: null, serialised: true, hasChassis: false })).id;
    });
    const type = await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.product_types (name) select $1 from p returning id`, [`Scooter ${tag()}`]);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, 12 from p`, [itemId, type?.id]);
    const intake = async (photoIds: string[] = []) => as(head, async (ctx) => takeIn(ctx, {
      partyId: null, customer: { phone: mobile(), name: 'Asha Rao', email: null, pincode: '411001', city: 'Pune' }, itemId, modelText: null,
      productTypeId: null, serialNo: `SN-${tag()}`, colour: null, issue: 'Won’t power on', note: null, itemsLeft: [], warranty: 'non_warranty',
      warrantyReason: null, photoIds, customerSignatureId: await file('job_signature'), receiverSignatureId: await file('job_signature'),
    }));
    return { typeId: type?.id ?? '', intake };
  }

  it('leaves a job unassigned, with its message, while nobody is set up for the type', async () => {
    const { intake } = await setup();
    const job = await intake();
    expect(job.technician).toBeNull();
    expect(await one('select technician_id from radcore.jobs where id = $1', [job.id])).toMatchObject({ technician_id: null });
  });

  it('gives jobs round robin among the active technicians set up for the type, skipping the switched off', async () => {
    const { typeId, intake } = await setup();
    const [a, b, c] = [await user(), await user(), await user()];
    for (const [u, active] of [[a, true], [b, true], [c, false]] as const) {
      await as(head, (ctx) => setTechnician(ctx, { userId: u, active, productTypeIds: [typeId] }));
    }
    const got = [];
    for (let i = 0; i < 4; i++) got.push((await intake()).technician);
    // Two active technicians, in turn, so the 3rd goes to whoever had the 1st.
    expect(new Set(got.slice(0, 2)).size).toBe(2);
    expect(got[2]).toBe(got[0]);
    expect(got[3]).toBe(got[1]);
    expect(got).not.toContain(null);
  });

  it('refuses a person whose role does not work jobs, and removing a technician with open jobs', async () => {
    const { typeId, intake } = await setup();
    expect(await code(as(head, async (ctx) => setTechnician(ctx, { userId: await user('counter'), active: true, productTypeIds: [typeId] })))).toBe('cannot_work_jobs');
    const a = await user();
    await as(head, (ctx) => setTechnician(ctx, { userId: a, active: true, productTypeIds: [typeId] }));
    const job = await intake();
    expect(await code(as(head, (ctx) => dropTechnician(ctx, { userId: a })))).toBe('has_open_jobs');
    const b = await user();
    await as(head, (ctx) => setTechnician(ctx, { userId: b, active: true, productTypeIds: [typeId] }));
    await as(head, (ctx) => reassign(ctx, { id: job.id, userId: b, reason: 'Covering lunch' }));
    await as(head, (ctx) => dropTechnician(ctx, { userId: a }));
    expect((await as(head, technicianSetup)).technicians.some((t) => t.userId === a)).toBe(false);
  });

  it('rings the new job for its technician until "Got it", moves the alarm on a reassignment, and flags one outside the rules', async () => {
    const { typeId, intake } = await setup();
    const [a, b, outsider] = [await user(), await user(), await user()];
    for (const u of [a, b]) await as(head, (ctx) => setTechnician(ctx, { userId: u, active: true, productTypeIds: [typeId] }));
    const job = await intake();
    const first = job.technician === (await one<{ display_name: string }>('select display_name from radcore.users where id = $1', [a]))?.display_name ? a : b;
    const second = first === a ? b : a;
    expect((await as(tech(first), jobAlarm)).jobs.map((j) => j.id)).toEqual([job.id]);
    // The bell carries it too: the text is the Service No only.
    const bell = await as(tech(first), (ctx) => myNotificationsPage(ctx, { limit: 10, filter: {} }));
    expect(bell.items[0]).toMatchObject({ kind: 'service.job_assigned', text: `New job ${job.number}` });
    // Only the job's own technician may say "Got it".
    expect(await code(as(tech(second), (ctx) => jobSeen(ctx, { id: job.id })))).toBe('not_found');
    expect(reassignJob.input.safeParse({ id: job.id, userId: second, reason: ' ' }).success).toBe(false);
    // A reassignment: the old alarm stops, the new one rings, the history says why, and the rules were followed.
    expect(await as(head, (ctx) => reassign(ctx, { id: job.id, userId: second, reason: 'Better with scooters' }))).toEqual({ outsideRules: false });
    expect((await as(tech(first), jobAlarm)).jobs).toEqual([]);
    expect((await as(tech(second), jobAlarm)).jobs.map((j) => j.id)).toEqual([job.id]);
    expect(await code(as(head, (ctx) => reassign(ctx, { id: job.id, userId: second, reason: 'Again' })))).toBe('same_technician');
    await as(tech(second), (ctx) => jobSeen(ctx, { id: job.id }));
    expect((await as(tech(second), jobAlarm)).jobs).toEqual([]);
    expect(await one('select technician_seen_at is not null as seen from radcore.jobs where id = $1', [job.id])).toMatchObject({ seen: true });
    // To someone not set up for the type: allowed, and flagged in the history.
    expect(await as(head, (ctx) => reassign(ctx, { id: job.id, userId: outsider, reason: 'Nobody else in' }))).toEqual({ outsideRules: true });
    const card = await as(head, (ctx) => jobById(ctx, { id: job.id }));
    expect(card.events.map((e) => e.reason)).toEqual([null, 'Better with scooters', 'Nobody else in']);
    expect((await one('select count(*)::int as n from radcore.job_events where job_id = $1 and outside_rules', [job.id]))).toMatchObject({ n: 1 });
  });

  it('asks a reason only when a job moves from one technician to another, judged on the job as locked', async () => {
    const { typeId, intake } = await setup();
    const job = await intake();
    const [a, b] = [await user(), await user()];
    for (const u of [a, b]) await as(head, (ctx) => setTechnician(ctx, { userId: u, active: true, productTypeIds: [typeId] }));
    // Two people assigning at once: whoever comes second is moving it, and must say why.
    const both = await Promise.all([a, b].map((userId) => code(as(head, (ctx) => reassign(ctx, { id: job.id, userId })))));
    expect([...both].sort()).toEqual(['ok', 'reason_needed']);
    const other = both[0] === 'ok' ? b : a;
    await as(head, (ctx) => reassign(ctx, { id: job.id, userId: other, reason: 'Covering' }));
    expect((await as(head, (ctx) => jobById(ctx, { id: job.id }))).events.map((e) => e.reason)).toEqual([null, null, 'Covering']);
  });

  it('shows a technician only their own jobs', async () => {
    const { typeId, intake } = await setup();
    const [a, b] = [await user(), await user()];
    for (const u of [a, b]) await as(head, (ctx) => setTechnician(ctx, { userId: u, active: true, productTypeIds: [typeId] }));
    const ids = [(await intake()).id, (await intake()).id];
    const seen = await as(tech(a), (ctx) => jobQueue(ctx, {}));
    const mine = await one<{ n: number }>('select count(*)::int as n from radcore.jobs where technician_id = $1 and id = any($2)', [`user:${a}`, ids]);
    expect(seen.jobs.filter((j) => ids.includes(j.id))).toHaveLength(mine?.n ?? -1);
    const other = (await one<{ id: string }>('select id from radcore.jobs where technician_id = $1 and id = any($2)', [`user:${b}`, ids]))?.id ?? '';
    expect(await code(as(tech(a), (ctx) => jobById(ctx, { id: other })))).toBe('not_found');
  });
  it('lets only a job’s own technician (at own scope) download its signatures and photos', async () => {
    const { typeId, intake } = await setup();
    const [a, b] = [await user(), await user()];
    await as(head, (ctx) => setTechnician(ctx, { userId: a, active: true, productTypeIds: [typeId] }));
    const photo = await file('job_photo');
    const job = await intake([photo]);
    expect(job.technician).not.toBeNull();
    const sig = (await one<{ file_id: string }>('select file_id from radcore.job_signatures where job_id = $1 limit 1', [job.id]))?.file_id ?? '';
    // Nobody else's id opens it: the other technician finds nothing, whichever link they ask.
    expect(await code(as(tech(b), (ctx) => jobSignatureLink(ctx, { id: sig })))).toBe('not_found');
    expect(await code(as(tech(b), (ctx) => jobPhotoLink(ctx, { id: photo })))).toBe('not_found');
    expect(await code(as(tech(a), (ctx) => jobPhotoLink(ctx, { id: photo })))).not.toBe('not_found');
    // The job's own technician gets past the scope check (the test context has no file store to make the link).
    expect(await code(as(tech(a), (ctx) => jobSignatureLink(ctx, { id: sig })))).not.toBe('not_found');
  });
});
