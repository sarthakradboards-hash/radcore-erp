// RAD-187 (M6-W8; ADR-011 §2, §5) on a real PostgreSQL, as the runtime login: the steps around hand-back. Repair done takes a
// job from repair to ready (repaired); back to repair and cancel and reopen need a reason, and each keeps its history row; a job
// not repaired is handed back as returned, one that was repaired is not (it needs its bill); handed back never reopens. Each
// move needs its own key, and a technician moves only a job assigned to them.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFinancialYear } from '@radcore/lib-accounts';
import { AppError, type Ctx, type Principal, today } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { backToRepair, cancel, jobById, repairDone, reopen, returnUnrepaired, takeIn } from '@radcore/lib-service';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the hand-back tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('handing a job back', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => { await pool.end(); await su.end(); });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  // A return locks today's period before the job (ADR-011 §9.1), so this file opens the year itself: the run is shuffled.
  beforeAll(async () => { await run((c) => openFinancialYear(c, today()), person([])); });
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const sys = (text: string, values: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const file = async () => (await sys(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
    select 'job_signature', $1, 'f.png', 'image/png', 2048, 'ready' from p returning id`, [`job_signature/${randomUUID()}`])).rows[0].id as string;
  const desk = person(['jobs:read', 'jobs:intake', 'jobs:hand_back', 'jobs:cancel']);
  const tech = person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work']);

  /** A job received at the desk, assigned to `tech`, then put in `status` (with its outcome) as W4 to W6 would have. */
  async function job(status: string, outcome: string | null = null, diagnosed = false) {
    const typeId = (await sys('insert into radcore.product_types (name) select $1 from p returning id', [`Type ${randomBytes(4).toString('hex')}`])).rows[0].id as string;
    const { id } = await run(async (ctx) => takeIn(ctx, { partyId: null, customer: { phone: `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`,
      name: 'Ravi Kumar', email: null, pincode: null, city: null }, itemId: null, modelText: 'Mystery', productTypeId: typeId, serialNo: null, colour: null,
    issue: 'Wobbles', note: null, itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await file(),
    receiverSignatureId: await file() }), desk);
    await sys('update radcore.jobs set technician_id = $1, status = $2, outcome = $3 from p where id = $4', [`user:${(tech as { userId: string }).userId}`, status, outcome, id]);
    if (diagnosed) await sys('insert into radcore.job_diagnoses (job_id, note) select $1, $2 from p', [id, 'Bad battery']);
    return id;
  }
  const state = async (id: string) => (await sys('select status, outcome from radcore.jobs where id = $1', [id])).rows[0] as { status: string; outcome: string | null };
  const events = async (id: string) => (await sys('select from_status, to_status, reason from radcore.job_events where job_id = $1 order by created_at, id', [id])).rows
    .map((r: { from_status: string | null; to_status: string; reason: string | null }) => `${r.from_status ?? ''}>${r.to_status}:${r.reason ?? ''}`);

  it('takes a repaired job from repair to ready, and back to repair with a reason', async () => {
    const id = await job('repair');
    expect(await code(run((c) => repairDone(c, { id }), person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work'])))).toBe('not_found');
    expect(await code(run((c) => repairDone(c, { id }), tech))).toBe('ok');
    expect(await state(id)).toEqual({ status: 'ready', outcome: 'repaired' });
    expect(await code(run((c) => repairDone(c, { id }), tech))).toBe('wrong_status');
    expect(await code(run((c) => backToRepair(c, { id, reason: 'Failed the test ride' }), tech))).toBe('ok');
    expect(await state(id)).toEqual({ status: 'repair', outcome: null });
    expect((await events(id)).slice(-2)).toEqual(['repair>ready:', 'ready>repair:Failed the test ride']);
  });

  it('hands back a job that was not repaired as returned, and refuses one that was', async () => {
    const no = await job('ready', 'not_repaired');
    const yes = await job('ready', 'repaired');
    expect(await code(run((c) => returnUnrepaired(c, { id: no, payments: [] }), tech))).toBe('not_found');
    expect(await code(run((c) => returnUnrepaired(c, { id: yes, payments: [] }), desk))).toBe('was_repaired');
    expect(await code(run((c) => returnUnrepaired(c, { id: no, payments: [] }), desk))).toBe('ok');
    expect(await state(no)).toEqual({ status: 'returned', outcome: 'not_repaired' });
    expect(await code(run((c) => returnUnrepaired(c, { id: no, payments: [] }), desk))).toBe('wrong_status');
  });

  it('cancels a job with a reason and reopens it to where it was, and never reopens a handed-back one', async () => {
    const undiagnosed = await job('diagnosis');
    const diagnosed = await job('repair', null, true);
    const done = await job('handed_back', 'repaired');
    expect(await code(run((c) => cancel(c, { id: undiagnosed, reason: 'Customer left' }), tech))).toBe('not_found');
    expect(await code(run((c) => cancel(c, { id: undiagnosed, reason: 'Customer left' }), desk))).toBe('ok');
    expect(await code(run((c) => cancel(c, { id: diagnosed, reason: 'Too dear' }), desk))).toBe('ok');
    expect(await state(undiagnosed)).toEqual({ status: 'cancelled', outcome: null });
    expect(await code(run((c) => cancel(c, { id: done, reason: 'x' }), desk))).toBe('wrong_status');
    expect(await code(run((c) => reopen(c, { id: done, reason: 'Came back' }), desk))).toBe('wrong_status');
    expect(await code(run((c) => reopen(c, { id: undiagnosed, reason: 'Came back' }), desk))).toBe('ok');
    expect(await code(run((c) => reopen(c, { id: diagnosed, reason: 'Came back' }), desk))).toBe('ok');
    expect((await state(undiagnosed)).status).toBe('diagnosis');
    expect((await state(diagnosed)).status).toBe('quote');
    expect(await events(diagnosed)).toContain('repair>cancelled:Too dear');
    expect(await events(diagnosed)).toContain('cancelled>quote:Came back');
    // A job returned unrepaired reopens too, and loses its outcome.
    const returned = await job('returned', 'not_repaired');
    expect(await code(run((c) => reopen(c, { id: returned, reason: 'Wants it looked at again' }), desk))).toBe('ok');
    expect(await state(returned)).toEqual({ status: 'diagnosis', outcome: null });
    expect((await run((c) => jobById(c, { id: returned }), desk)).events.at(-1)?.reason).toBe('Wants it looked at again');
  });
});
