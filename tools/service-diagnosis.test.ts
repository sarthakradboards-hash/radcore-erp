// RAD-183 (M6-W4; ADR-011 §2, §5, §6) on a real PostgreSQL, as the runtime login: a technician's diagnosis. The type's
// checklist is ticked, and a change of type swaps it and keeps the old ticks; parts are picked from the catalog only,
// those fitting the model marked; submitting stamps the diagnosis and moves the job to quote; "can't be fixed" moves it
// to ready, not repaired, with its reason. Only the assigned technician works it, only in diagnosis, and no answer has a
// price. Each test makes its own model, parts and job.
import { randomBytes, randomUUID } from 'node:crypto';
import { percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { cantFix, diagnose, jobById, jobPartsPicker, jobWork, setJobChecks, setJobParts, takeIn } from '@radcore/lib-service';
import { getJobWork, listJobParts } from '@radcore/lib-service/contract';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();

it('answers no price on the diagnosis contracts (ADR-011 §5)', () => {
  const fields = (s: object) => JSON.stringify(Object.keys((s as { shape: object }).shape));
  expect(fields(getJobWork.output)).not.toMatch(/price|rate|amount/i);
  expect(fields(listJobParts.output.shape.parts.element)).not.toMatch(/price|rate|amount/i);
});

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the diagnosis tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('diagnosing a job', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const desk = person(['jobs:read', 'jobs:intake']);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = desk) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const sys = (text: string, values: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const file = async (kind: string) => (await sys(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
    select $1, $2, 'f.png', 'image/png', 2048, 'ready' from p returning id`, [kind, `${kind}/${randomUUID()}`])).rows[0].id as string;

  /** A stock item, as a model or a part would be. */
  const item = (name: string) => run(async (ctx) => {
    const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
    const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
    await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('18'), source: 'Test', note: null, reason: 'Test' });
    return (await addItem(ctx, { sku: `D-${randomBytes(8).toString('hex').toUpperCase()}`, name: `${name} ${tag()}`, categoryId, hsn, unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false })).id;
  }, person(['items:write', 'gst:write']));
  const type = async (lines: string[]) => {
    const id = (await sys('insert into radcore.product_types (name) select $1 from p returning id', [`Type ${tag()}`])).rows[0].id as string;
    for (const [n, text] of lines.entries()) await sys('insert into radcore.checklist_items (product_type_id, position, text) select $1, $2, $3 from p', [id, n + 1, text]);
    return id;
  };
  const model = async (typeId: string) => {
    const id = await item('Unicycle');
    await sys('insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, 12 from p', [id, typeId]);
    return id;
  };
  const part = async (typeId: string, fits: string[]) => {
    const id = await item('Part');
    await sys('insert into radcore.service_parts (item_id, product_type_id) select $1, $2 from p', [id, typeId]);
    for (const m of fits) await sys('insert into radcore.service_part_fits (part_id, model_id) select $1, $2 from p', [id, m]);
    return id;
  };

  /** A job in diagnosis of a model of a type with a 3-line checklist, assigned to a technician (as W3 will). */
  async function job() {
    const typeId = await type(['Battery', 'Motor', 'Tyre']);
    const itemId = await model(typeId);
    const fitting = await part(typeId, [itemId]);
    const other = await part(typeId, [await model(typeId)]);
    const any = await part(typeId, []);
    const { id } = await run(async (ctx) => takeIn(ctx, {
      partyId: null, customer: { phone: `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`, name: 'Ravi Kumar', email: null,
        pincode: null, city: null }, itemId, modelText: null, productTypeId: null, serialNo: null, colour: null, issue: 'Wobbles', note: null,
      itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await file('job_signature'),
      receiverSignatureId: await file('job_signature') }));
    const tech = person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work']);
    await sys('update radcore.jobs set technician_id = $1 from p where id = $2', [`user:${(tech as { userId: string }).userId}`, id]);
    return { id, typeId, tech, fitting, other, any };
  }

  it('ticks the checklist, picks parts that fit (all one step away), and submits the diagnosis to quote', async () => {
    const { id, typeId, tech, fitting, other, any } = await job();
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, tech);
    expect((await as((ctx) => jobWork(ctx, { id }))).checklist).toEqual([
      { position: 1, text: 'Battery', ok: null }, { position: 2, text: 'Motor', ok: null }, { position: 3, text: 'Tyre', ok: null }]);
    await as((ctx) => setJobChecks(ctx, { id, productTypeId: typeId, checks: [{ position: 1, ok: true }, { position: 2, ok: false }] }));
    expect(await code(as((ctx) => setJobChecks(ctx, { id, productTypeId: typeId, checks: [{ position: 4, ok: true }] })))).toBe('invalid_input');
    const picker = (await as((ctx) => jobPartsPicker(ctx, { id }))).parts;
    expect(Object.fromEntries(picker.map((p) => [p.itemId, p.fits]))).toEqual({ [fitting]: true, [other]: false, [any]: true });
    await as((ctx) => setJobParts(ctx, { id, parts: [{ itemId: fitting, quantity: 2 }, { itemId: other, quantity: 1 }] }));
    // Only the catalog's parts of the job's type.
    const stranger = await part(await type(['X']), []);
    expect(await code(as((ctx) => setJobParts(ctx, { id, parts: [{ itemId: stranger, quantity: 1 }] })))).toBe('not_a_part');
    await as((ctx) => diagnose(ctx, { id, note: 'Motor bearing worn; tyre fine' }));
    const work = await as((ctx) => jobWork(ctx, { id }));
    expect(work.checklist.map((l) => l.ok)).toEqual([true, false, null]);
    expect(work.parts.map((p) => [p.itemId, p.quantity]).toSorted()).toEqual([[fitting, 2], [other, 1]].toSorted());
    expect(work.diagnosis).toMatchObject({ note: 'Motor bearing worn; tyre fine' });
    const card = await as((ctx) => jobById(ctx, { id }));
    expect(card.status).toBe('quote');
    expect(card.events.at(-1)).toMatchObject({ from: 'diagnosis', to: 'quote', reason: null });
    // Diagnosed: nothing more changes it here.
    expect(await code(as((ctx) => diagnose(ctx, { id, note: 'Again' })))).toBe('wrong_status');
    expect(await code(as((ctx) => setJobParts(ctx, { id, parts: [] })))).toBe('wrong_status');
  });

  it('swaps the checklist with the product type and keeps what was ticked', async () => {
    const { id, typeId, tech, fitting } = await job();
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, tech);
    const scooter = await type(['Brakes', 'Lights']);
    await as((ctx) => setJobChecks(ctx, { id, productTypeId: typeId, checks: [{ position: 3, ok: true }] }));
    await as((ctx) => setJobParts(ctx, { id, parts: [{ itemId: fitting, quantity: 1 }] }));
    await as((ctx) => setJobChecks(ctx, { id, productTypeId: scooter, checks: [{ position: 2, ok: false }] }));
    let work = await as((ctx) => jobWork(ctx, { id }));
    expect(work).toMatchObject({ productTypeId: scooter, parts: [] });
    expect(work.checklist).toEqual([{ position: 1, text: 'Brakes', ok: null }, { position: 2, text: 'Lights', ok: false }]);
    await as((ctx) => setJobChecks(ctx, { id, productTypeId: typeId, checks: [{ position: 3, ok: true }] }));
    work = await as((ctx) => jobWork(ctx, { id }));
    expect(work.checklist.map((l) => l.ok)).toEqual([null, null, true]);
    expect(await code(as((ctx) => setJobChecks(ctx, { id, productTypeId: randomUUID(), checks: [] })))).toBe('unknown_product_type');
  });

  it('sends a job that can’t be fixed to ready, not repaired, with its reason', async () => {
    const { id, tech } = await job();
    await run((ctx) => cantFix(ctx, { id, reason: 'Frame cracked beyond repair' }), tech);
    expect(await run((ctx) => jobWork(ctx, { id }), tech)).toMatchObject({ outcome: 'not_repaired', diagnosis: null });
    const card = await run((ctx) => jobById(ctx, { id }), tech);
    expect(card.status).toBe('ready');
    expect(card.events.at(-1)).toMatchObject({ from: 'diagnosis', to: 'ready', reason: 'Frame cracked beyond repair' });
  });

  it('lets only the assigned technician work the job', async () => {
    const { id } = await job();
    const another = person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work']);
    expect(await code(run((ctx) => jobPartsPicker(ctx, { id }), another))).toBe('not_found');
    expect(await code(run((ctx) => diagnose(ctx, { id, note: 'x' }), another))).toBe('not_found');
    expect(await code(run((ctx) => cantFix(ctx, { id, reason: 'x' }), another))).toBe('not_found');
  });
});
