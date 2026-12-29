// What the service tests (RAD-183, RAD-185, RAD-191, RAD-231) share: a route's service as the handler runs it, and the
// shared database's people, items, models, parts and jobs. Each test makes its own.
import { randomBytes, randomUUID } from 'node:crypto';
import { type Contract, type In, type Out, PLATFORM_ERRORS, percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { answerEstimateNow, diagnose, orderPart, sendEstimateNow, setEstimate, setJobParts, takeIn } from '@radcore/lib-service';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, expect } from 'vitest';
import serviceRoutes from '../apps/api/src/routes/service.ts';

export const url = process.env['TEST_DATABASE_URL'];
export const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
export const WRITE = { readOnly: false, isolation: 'read committed' } as const;
export const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
export const tag = () => randomBytes(6).toString('hex').toUpperCase();

/** A route's service as the handler runs it: what it answers must satisfy the contract's output, and what it refuses must be declared (else 500). */
export async function viaRoute<C extends Contract>(contract: C, ctx: Ctx, input: In<C>): Promise<Out<C>> {
  const route = serviceRoutes.find((r) => r.contract === contract);
  if (route === undefined) throw new Error('route not registered');
  const declared = new Set([...Object.keys(PLATFORM_ERRORS), ...contract.errors, ...Object.keys(contract.dbErrors ?? {})]);
  let out: unknown;
  let failed: unknown;
  try {
    out = await route.service(ctx, input, { before: undefined });
  } catch (e) {
    failed = e;
  }
  expect(failed instanceof AppError ? declared.has(failed.code) : true).toBe(true);
  expect(failed === undefined ? contract.output.safeParse(out).success : true).toBe(true);
  if (failed !== undefined) throw failed;
  return out as Out<C>;
}

/** Called inside a describe, which it closes the pools of. `run` acts as the desk unless told otherwise. */
export function serviceWorld(who = person(['jobs:read', 'jobs:intake']), suMax = 1) {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: suMax });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = who, settings?: Settings) =>
    runInTransaction(db, WRITE, as, randomUUID(), (ctx) => fn(settings === undefined ? ctx : { ...ctx, settings }));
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
  async function job(bare = false) {
    const typeId = await type(['Battery', 'Motor', 'Tyre']);
    const itemId = await model(typeId);
    const fitting = await part(typeId, [itemId]);
    const other = await part(typeId, [await model(typeId)]);
    const any = await part(typeId, []);
    const { id } = await run(async (ctx) => takeIn(ctx, {
      partyId: null, customer: { phone: `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`, name: 'Ravi Kumar', email: null,
        pincode: null, city: null }, itemId: bare ? null : itemId, modelText: bare ? 'Mystery' : null, productTypeId: bare ? typeId : null, serialNo: null, colour: null, issue: 'Wobbles', note: null,
      itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await file('job_signature'),
      receiverSignatureId: await file('job_signature') }));
    const tech = person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work']);
    await sys('update radcore.jobs set technician_id = $1 from p where id = $2', [`user:${(tech as { userId: string }).userId}`, id]);
    return { id, typeId, tech, fitting, other, any };
  }

  /** A job in repair: diagnosed with a part picked, priced by the service head at ₹150 and approved by phone. */
  async function repairJob(open?: { itemId?: string }) {
    const made = await job();
    await run((ctx) => setJobParts(ctx, { id: made.id, parts: [{ itemId: made.fitting, count: 2 }] }), made.tech);
    if (open !== undefined) await run((ctx) => orderPart(ctx, { id: made.id, itemId: made.fitting, count: 1, expectedOn: '2099-01-01' }), made.tech);
    await run((ctx) => diagnose(ctx, { id: made.id, note: 'Motor worn' }), made.tech);
    const head = person(['jobs:read', 'estimates:read', 'estimates:write']);
    await run((ctx) => setEstimate(ctx, { id: made.id, lines: [{ kind: 'part', itemId: made.fitting, count: 2, rate: '150' as never }] }), head);
    await run((ctx) => sendEstimateNow(ctx, { id: made.id }), head);
    await run((ctx) => answerEstimateNow(ctx, { id: made.id, version: 1, how: 'phone', answer: { result: 'approved' } }), head);
    return { ...made, head };
  }

  return { pool, su, db, desk: who, run, code, sys, file, item, type, model, part, job, repairJob };
}
