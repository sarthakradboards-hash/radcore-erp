// RAD-180 (M6-W1; ADR-011 §2 to §5) on a real PostgreSQL, as the runtime login: a device taken in at the desk. It is
// received and numbered S… (the series that never resets); the customers with the phone are found, each lookup logged,
// and one chosen, or a new one made under jobs:intake alone (not over one with that phone); a warranty against the
// worked-out one needs jobs:warranty and a reason; the queue groups open jobs by stage; a technician sees only the jobs
// assigned to them, and the job card answers no price or contact. Each test makes its own model and files.
import { randomBytes, randomUUID } from 'node:crypto';
import { percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { jobById, jobCustomer, jobDevice, jobModels, jobQueue, takeIn } from '@radcore/lib-service';
import { getJob, takeInJob } from '@radcore/lib-service/contract';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { warrantyFor } from '../packages/lib-service/src/services/jobs.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DESK = ['jobs:read', 'jobs:intake'];
const SETUP = ['items:write', 'gst:write'];
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const mobile = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;

it('works the warranty out from the sale date: covered to the day before its anniversary, a short month at its end', () => {
  expect(warrantyFor(null, 12, '2026-12-05')).toBe('non_warranty');
  expect(warrantyFor('2025-12-05', null, '2026-12-05')).toBe('non_warranty');
  expect(warrantyFor('2025-12-05', 12, '2026-12-04')).toBe('warranty');
  expect(warrantyFor('2025-12-05', 12, '2026-12-05')).toBe('out_of_warranty');
  expect(warrantyFor('2026-01-31', 1, '2026-02-27')).toBe('warranty');
  expect(warrantyFor('2026-01-31', 1, '2026-02-28')).toBe('out_of_warranty');
  expect(warrantyFor('2026-11-30', 3, '2027-02-27')).toBe('warranty');
  expect(warrantyFor('2026-06-15', 0, '2026-06-15')).toBe('out_of_warranty');
});

it('takes no price, payment or contact on a job card (ADR-011 §5)', () => {
  const fields = (s: { shape: object }) => Object.keys(s.shape).join(' ');
  expect(fields(getJob.output)).not.toMatch(/price|rate|amount|paid|balance|phone|email/i);
  expect(takeInJob.errors).toEqual(expect.arrayContaining(['warranty_override', 'not_a_model']));
});

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the intake tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('taking a device in at the desk', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const desk = person(DESK);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = desk) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const one = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) => (await su.query<T>(text, values)).rows[0];
  const file = async (kind: 'job_photo' | 'job_signature') => (await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
    insert into radcore.files (kind, store_key, filename, content_type, size, status) select $1, $2, 'f.png', 'image/png', 2048, 'ready'
    from p returning id`, [kind, `${kind}/${randomUUID()}`]))?.id ?? '';

  /** A model we service (12 months' warranty, its type `typed`, else none), and a job's worth of input for a new customer. */
  async function setup(typed = true) {
    const itemId = await run(async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      return (await addItem(ctx, { sku: `W-${randomBytes(8).toString('hex').toUpperCase()}`, name: `Unicycle ${tag()}`, categoryId, hsn, unit: 'NOS',
        barcode: null, serialised: true, hasChassis: false })).id;
    }, person(SETUP));
    const type = await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.product_types (name) select $1 from p returning id`, [`Unicycle ${tag()}`]);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, 12 from p`, [itemId, typed ? type?.id : null]);
    const phone = mobile();
    const input = async () => ({
      partyId: null as string | null, customer: { phone, name: 'Asha Rao', email: null, pincode: '411001', city: 'Pune' } as const,
      itemId, modelText: null, productTypeId: null as string | null, serialNo: `SN-${tag()}`,
      colour: 'Black', issue: 'Won’t power on', note: null, itemsLeft: ['charger' as const], warranty: 'non_warranty' as const, warrantyReason: null,
      photoIds: [await file('job_photo')], customerSignatureId: await file('job_signature'), receiverSignatureId: await file('job_signature'),
    });
    return { itemId, phone, input, typeId: type?.id ?? '' };
  }

  it('numbers the job S…, finds the customer by phone, and puts it in the queue at diagnosis', async () => {
    const { itemId, phone, input, typeId } = await setup();
    expect((await run(jobModels)).items.find((m) => m.itemId === itemId)).toMatchObject({ warrantyMonths: 12 });
    // A serial we never sold: no unit, no sale date, so not under warranty unless jobs:warranty says so.
    expect(await run((ctx) => jobDevice(ctx, { serialNo: 'NOT-OURS-1', itemId }))).toMatchObject({ unitId: null, soldOn: null, warrantyMonths: 12,
      warranty: 'non_warranty' });
    expect(await run((ctx) => jobCustomer(ctx, { phone }))).toEqual({ customers: [] });
    const firstIn = await input();
    const first = await run((ctx) => takeIn(ctx, firstIn));
    expect(first.number).toMatch(/^S[0-9]{3,}$/);
    // The phone has a customer now: a new one with it is refused, and the one found is chosen.
    expect(await code(run(async (ctx) => takeIn(ctx, await input())))).toBe('buyer_has_party');
    const [asha] = (await run((ctx) => jobCustomer(ctx, { phone }))).customers;
    const second = await run(async (ctx) => takeIn(ctx, { ...await input(), customer: null, partyId: asha?.id ?? '' }));
    expect(Number(second.number.slice(1))).toBeGreaterThan(Number(first.number.slice(1)));
    const found = await run((ctx) => jobCustomer(ctx, { phone }));
    expect(found.customers).toHaveLength(1);
    expect(found.customers[0]?.name).toBe('Asha Rao');
    expect(found.customers[0]?.jobs.map((j) => j.number)).toEqual([second.number, first.number]);
    // Each lookup that showed the customer is logged against them (the architect on RAD-180).
    expect((await one<{ n: string }>("select count(*) as n from radcore.access_log where record_table = 'parties' and record_id = $1",
      [asha?.id]))?.n).toBe('2');
    expect((await one<{ product_type_id: string }>('select product_type_id from radcore.jobs where id = $1', [first.id]))?.product_type_id)
      .toBe(typeId);
    const card = await run((ctx) => jobById(ctx, { id: first.id }));
    expect(card).toMatchObject({ number: first.number, status: 'diagnosis', customer: 'Asha Rao', itemsLeft: ['charger'], warranty: 'non_warranty' });
    expect(card.photoIds).toHaveLength(1);
    expect(card.signatureIds.customer).not.toBeNull();
    expect(card.events).toEqual([expect.objectContaining({ from: null, to: 'diagnosis' })]);
    const queue = await run((ctx) => jobQueue(ctx, {}));
    expect(queue.counts.find((c) => c.status === 'diagnosis')?.n).toBeGreaterThanOrEqual(2);
    expect(queue.jobs.map((j) => j.id)).toEqual(expect.arrayContaining([first.id, second.id]));
    // A job just received is on its diagnosis clock, for the 2 days the setting gives, with no turnaround yet (RAD-186).
    expect(queue.jobs.find((j) => j.id === first.id)).toMatchObject({ clock: { kind: 'diagnosis', state: 'normal', allowedMs: 2 * 86_400_000 }, daysOpen: { days: 0, band: 'green' } });
    expect(card.tat).toBeNull();
  });

  it('counts every overdue job and lists only those with show overdue (RAD-186)', async () => {
    const [{ input: lateInput }, { input: freshInput }] = [await setup(), await setup()];
    const late = await run(async (ctx) => takeIn(ctx, await lateInput()));
    const fresh = await run(async (ctx) => takeIn(ctx, await freshInput()));
    // Received 3 days ago, past its 2 days to diagnose: the replica role lets the test move the append-only history's stamp.
    await su.query('set session_replication_role = replica');
    try {
      await su.query("update radcore.job_events set created_at = now() - interval '3 days' where job_id = $1", [late.id]);
    } finally {
      await su.query('set session_replication_role = origin');
    }
    const all = await run((ctx) => jobQueue(ctx, {}));
    const only = await run((ctx) => jobQueue(ctx, { show: 'overdue' }));
    expect(all.overdue).toBe(only.jobs.length);
    expect(only.jobs.map((j) => j.id)).toContain(late.id);
    expect(only.jobs.map((j) => j.id)).not.toContain(fresh.id);
    expect(only.jobs.every((j) => j.clock?.state === 'overdue')).toBe(true);
    expect(all.jobs.find((j) => j.id === fresh.id)?.clock?.state).toBe('normal');
    // The overdue come first in the whole queue.
    expect(all.jobs[0]?.clock?.state).toBe('overdue');
  });

  it('needs jobs:warranty and a reason for a warranty other than the worked-out one', async () => {
    const { input } = await setup();
    expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), warranty: 'warranty' })))).toBe('warranty_override');
    const head = person([...DESK, 'jobs:warranty']);
    expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), warranty: 'warranty' }), head))).toBe('warranty_override');
    const { id } = await run(async (ctx) => takeIn(ctx, { ...await input(), warranty: 'warranty', warrantyReason: 'Bought from a dealer' }), head);
    expect(await run((ctx) => jobById(ctx, { id }))).toMatchObject({ warranty: 'warranty', warrantyReason: 'Bought from a dealer' });
  });

  it('refuses an item that isn’t a model, a customer or product type that isn’t one, and a file of another kind', async () => {
    const { input } = await setup();
    expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), itemId: randomUUID() })))).toBe('not_a_model');
    expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), customer: null, partyId: randomUUID() })))).toBe('invalid_input');
    expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), itemId: null, modelText: 'Other brand X1', productTypeId: randomUUID() }))))
      .toBe('invalid_input');
    expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), photoIds: [await file('job_signature')] })))).toBe('wrong_file_kind');
  });

  it('takes the model’s product type, else the one chosen at the desk, and refuses a job without one', async () => {
    const typed = await setup();
    expect(await code(run(async (ctx) => takeIn(ctx, { ...await typed.input(), productTypeId: (await setup()).typeId })))).toBe('type_from_model');
    const { input, typeId } = await setup(false);
    expect((await run(jobModels)).types).toEqual(expect.arrayContaining([expect.objectContaining({ id: typeId })]));
    expect(await code(run(async (ctx) => takeIn(ctx, await input())))).toBe('invalid_input');
    const { id } = await run(async (ctx) => takeIn(ctx, { ...await input(), productTypeId: typeId }));
    expect((await one<{ product_type_id: string }>('select product_type_id from radcore.jobs where id = $1', [id]))?.product_type_id).toBe(typeId);
  });

  it('refuses a serial of ours with no model chosen, a system or switched-off customer, and a file already on a job', async () => {
    const { itemId, input } = await setup();
    // The sale is the buyer's: a job's customer, so the invoice's party is a real one.
    const { id: first } = await run(async (ctx) => takeIn(ctx, await input()));
    const buyer = (await one<{ party_id: string }>('select party_id from radcore.jobs where id = $1', [first]))?.party_id;
    // A sale of a unit: replica role skips the sales tables' own rules, which aren't under test here.
    const serialNo = `OUR-${tag()}`;
    const lineId = randomUUID();
    let invoiceId: string | undefined;
    await su.query(`set session_replication_role = replica`);
    try {
      const invoice = await one<{ id: string }>(`insert into radcore.invoices (party_id, business_date, owner, status, created_by, updated_by, number, issuer_gstin, place_of_supply) values ($1, '2026-04-01', 'user:t', 'posted', 'system:test', 'system:test', $2, '27AAAAA0000A1Z5', '27') returning id`, [buyer, `T-${tag()}`]);
      invoiceId = invoice?.id;
      await su.query(`insert into radcore.invoice_lines (invoice_id, line_no, delivery_line_id, item_id, qty, rate, created_by, updated_by) values ($1, 1, $2, $3, 1, 1, 'system:test', 'system:test')`, [invoice?.id, lineId, itemId]);
      await su.query(`insert into radcore.units (item_id, serial_no, ownership, condition, sale_line_id, created_by, updated_by) values ($1, $2, 'customer', 'new', $3, 'system:test', 'system:test')`,
        [itemId, serialNo, lineId]);
    } finally {
      await su.query(`set session_replication_role = origin`);
    }
    try {
      expect(await run((ctx) => jobDevice(ctx, { serialNo }))).toMatchObject({ itemId, soldOn: '2026-04-01' });
      // Sold to a franchise with no rider recorded (D-054): the desk asks for the date instead of saying out of warranty.
      const toFranchise = async (on: boolean) => {
        await su.query('set session_replication_role = replica');
        await su.query('update radcore.invoices set to_franchise = $2 where id = $1', [invoiceId, on]);
        await su.query('set session_replication_role = origin');
      };
      await toFranchise(true);
      expect(await run((ctx) => jobDevice(ctx, { serialNo }))).toMatchObject({ soldOn: null, riderNeeded: true });
      expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), serialNo })))).toBe('rider_needed');
      // The way past it: a reason, from someone who may set a warranty (a reason alone isn't enough); the reason is kept.
      const reasoned = async () => ({ ...await input(), customer: null, partyId: buyer ?? '', serialNo, warrantyReason: 'Franchise stock, never sold to a rider' });
      expect(await code(run(async (ctx) => takeIn(ctx, await reasoned())))).toBe('rider_needed');
      const head = person([...DESK, 'jobs:warranty']);
      const decided = await run(async (ctx) => takeIn(ctx, await reasoned()), head);
      expect(await one('select warranty, warranty_reason from radcore.jobs where id = $1', [decided.id]))
        .toEqual({ warranty: 'non_warranty', warranty_reason: 'Franchise stock, never sold to a rider' });
      await toFranchise(false);
      expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), itemId: null, modelText: 'Other brand', serialNo, productTypeId: (await setup(false)).typeId })))).toBe('invalid_input');
      // A customer made, then made a system one or switched off, can't be chosen.
      const phone = ((await one<{ phone: string }>('select phone from radcore.parties where id = (select party_id from radcore.jobs where id = $1)', [first]))?.phone ?? '').slice(3);
      const [party] = (await run((ctx) => jobCustomer(ctx, { phone }))).customers;
      for (const set of ["system_key = 'test_system'", 'active = false']) {
        await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.parties set ${set} from p where id = $1`, [party?.id]);
        expect(await code(run(async (ctx) => takeIn(ctx, { ...await input(), customer: null, partyId: party?.id ?? '' })))).toBe('invalid_input');
        await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.parties set system_key = null, active = true from p where id = $1`, [party?.id]);
      }
      // A file already on a job is named, not left to the unique index.
      const photo = await one<{ file_id: string }>('select file_id from radcore.job_photos where job_id = $1', [first]);
      const reuse = await run(async (ctx) => takeIn(ctx, { ...await input(), customer: null, partyId: party?.id ?? '', photoIds: [photo?.file_id ?? ''] })).then(() => null, (e: unknown) => e);
      expect(reuse).toMatchObject({ code: 'invalid_input', issues: [expect.objectContaining({ path: ['photoIds', 0] })] });
      // One id sent as both signatures is named too.
      const both = await input();
      expect(await run(async (ctx) => takeIn(ctx, { ...both, receiverSignatureId: both.customerSignatureId })).then(() => null, (e: unknown) => e))
        .toMatchObject({ code: 'invalid_input', issues: [expect.objectContaining({ path: ['receiverSignatureId'] })] });
    } finally {
      // Removed, so no test sees an invoice it didn't make (the read sweep lists every invoice).
      await su.query(`set session_replication_role = replica`);
      await su.query('delete from radcore.units where sale_line_id = $1', [lineId]);
      await su.query('delete from radcore.invoice_lines where delivery_line_id = $1', [lineId]);
      await su.query('delete from radcore.invoices where id = $1', [invoiceId]);
      await su.query(`set session_replication_role = origin`);
    }
  });

  it('shows a technician only the jobs assigned to them', async () => {
    const { input } = await setup();
    const { id } = await run(async (ctx) => takeIn(ctx, await input()));
    const tech = person(['jobs:read'], ['jobs:read']);
    expect(await code(run((ctx) => jobById(ctx, { id }), tech))).toBe('not_found');
    expect((await run((ctx) => jobQueue(ctx, {}), tech)).jobs.map((j) => j.id)).not.toContain(id);
    // Assigned as W3 will assign it: the technician's principal id.
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) update radcore.jobs set technician_id = $1 from p where id = $2`,
      [`user:${(tech as { userId: string }).userId}`, id]);
    expect((await run((ctx) => jobById(ctx, { id }), tech)).id).toBe(id);
    expect((await run((ctx) => jobQueue(ctx, {}), tech)).jobs.map((j) => j.id)).toEqual([id]);
  });
});
