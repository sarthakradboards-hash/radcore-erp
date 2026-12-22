// RAD-183 (M6-W4; ADR-011 §2, §5, §6) on a real PostgreSQL, as the runtime login: a technician's diagnosis. The type's
// checklist is ticked, and a change of type swaps it and keeps the old ticks; parts are picked from the catalog only,
// those fitting the model marked; submitting stamps the diagnosis and moves the job to quote; "can't be fixed" moves it
// to ready, not repaired, with its reason. Only the assigned technician works it, only in diagnosis, and no answer has a
// price. Each test makes its own model, parts and job.
import { randomBytes, randomUUID } from 'node:crypto';
import { type Contract, type In, type Out, percentString, PLATFORM_ERRORS } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, linkPrincipal, revokeLink, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { answerEstimateNow, approveByLink, confirmPhotosByLink, cantFix, declineByLink, jobByLink, shareJobLink, diagnose, jobEstimate, notWorthRepairing, reviseEstimateNow, sendEstimateNow, setEstimate, jobById, jobPartsPicker, jobWork, setChecklist, setJobChecks, setJobParts, setJobType, takeIn } from '@radcore/lib-service';
import { answerEstimate, getJobWork, listJobParts, startJobPhoto, startJobSignature, approveJobLink, viewJobLink } from '@radcore/lib-service/contract';
import { addCategory, addItem, serviceItems } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import serviceRoutes from '../apps/api/src/routes/service.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
/** A route's service as the handler runs it: its answer must satisfy the contract's output, and what it refuses must be declared (else 500). */
async function viaRoute<C extends Contract>(contract: C, ctx: Ctx, input: In<C>): Promise<Out<C>> {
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
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();

it('answers no price on the diagnosis contracts (ADR-011 §5)', () => {
  // Every property name at any depth: a nested object (the diagnosis, a part) can't carry one either.
  const names = (s: z.ZodType) => [...JSON.stringify(z.toJSONSchema(s)).matchAll(/"([^"]+)":\{/g)].map((m) => m[1]).join(' ');
  expect(names(getJobWork.output)).toMatch(/checklist/);
  expect(names(getJobWork.output)).not.toMatch(/price|rate|amount/i);
  expect(names(listJobParts.output)).not.toMatch(/price|rate|amount/i);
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

  const store = { presignUpload: (kind: string) => Promise.resolve({ key: `${kind}/${randomUUID()}`, url: 'http://localhost/up', fields: {} }) } as unknown as FileStore;
  const drawing = { token: 'x'.repeat(43) as never, version: 1, filename: 'signature.png', contentType: 'image/png' as const };
  /** A signature drawn on the link and passed by the file check. */
  const sign = async (holder: Principal) => {
    const asLink = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, holder, randomUUID(), fn, store);
    const { id } = await asLink((ctx) => viaRoute(startJobSignature, ctx, drawing));
    await asLink((ctx) => confirmPhotosByLink(ctx));
    await sys("update radcore.files set status = 'ready', size = 2048 from p where id = $1", [id]);
    return id;
  };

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

  it('ticks the checklist, picks parts that fit (all one step away), and submits the diagnosis to quote', async () => {
    const { id, tech, fitting, other, any } = await job();
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, tech);
    const lines = (await as((ctx) => jobWork(ctx, { id }))).checklist;
    expect(lines).toEqual([{ text: 'Battery', ok: null, listed: true }, { text: 'Motor', ok: null, listed: true }, { text: 'Tyre', ok: null, listed: true }]);
    await as((ctx) => setJobChecks(ctx, { id, checks: [{ text: 'Battery', ok: true }, { text: 'Motor', ok: false }] }));
    expect(await code(as((ctx) => setJobChecks(ctx, { id, checks: [{ text: 'Chain', ok: true }] })))).toBe('invalid_input');
    const picker = (await as((ctx) => jobPartsPicker(ctx, { id }))).parts;
    expect(Object.fromEntries(picker.map((p) => [p.itemId, p.fits]))).toEqual({ [fitting]: true, [other]: false, [any]: true });
    await as((ctx) => setJobParts(ctx, { id, parts: [{ itemId: fitting, count: 2 }, { itemId: other, count: 1 }] }));
    // Only the catalog's parts of the job's type.
    const stranger = await part(await type(['X']), []);
    expect(await code(as((ctx) => setJobParts(ctx, { id, parts: [{ itemId: stranger, count: 1 }] })))).toBe('not_a_part');
    await as((ctx) => diagnose(ctx, { id, note: 'Motor bearing worn; tyre fine' }));
    const work = await as((ctx) => jobWork(ctx, { id }));
    expect(work.checklist.map((l) => l.ok)).toEqual([true, false, null]);
    expect(work.parts.map((p) => [p.itemId, p.count]).toSorted()).toEqual([[fitting, 2], [other, 1]].toSorted());
    expect(work.diagnosis).toMatchObject({ note: 'Motor bearing worn; tyre fine' });
    const card = await as((ctx) => jobById(ctx, { id }));
    expect(card.status).toBe('quote');
    expect(card.events.at(-1)).toMatchObject({ from: 'diagnosis', to: 'quote', reason: null });
    // Diagnosed: the diagnosis and ticks are done, but more work found can still add parts while it awaits the quote.
    expect(await code(as((ctx) => diagnose(ctx, { id, note: 'Again' })))).toBe('wrong_status');
    expect(await code(as((ctx) => setJobChecks(ctx, { id, checks: [] })))).toBe('wrong_status');
    await as((ctx) => setJobParts(ctx, { id, parts: [{ itemId: fitting, count: 3 }] }));
    await sys('update radcore.jobs set status = $1 from p where id = $2', ['repair', id]);
    expect(await code(as((ctx) => setJobParts(ctx, { id, parts: [] })))).toBe('wrong_status');
  });

  it('keeps ticks per line across a type change, which only an assigner makes, with a reason, on a type chosen at intake', async () => {
    const { id, typeId, tech } = await job(true);
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, tech);
    const assigner = person(['jobs:read', 'jobs:assign']);
    const scooter = await type(['Brakes', 'Lights']);
    await as((ctx) => setJobChecks(ctx, { id, checks: [{ text: 'Tyre', ok: true }] }));
    expect(await code(as((ctx) => setJobType(ctx, { id, productTypeId: scooter, reason: 'Wrong type' })))).toBe('not_found');
    await run((ctx) => setJobType(ctx, { id, productTypeId: scooter, reason: 'It is a scooter' }), assigner);
    let work = await as((ctx) => jobWork(ctx, { id }));
    expect(work).toMatchObject({ productTypeId: scooter, parts: [], typeFixed: false });
    expect(work.checklist.map((l) => [l.text, l.ok])).toEqual([['Brakes', null], ['Lights', null]]);
    expect((await as((ctx) => jobById(ctx, { id }))).events.at(-1)).toMatchObject({ from: 'diagnosis', to: 'diagnosis', reason: 'It is a scooter' });
    await run((ctx) => setJobType(ctx, { id, productTypeId: typeId, reason: 'Back again' }), assigner);
    work = await as((ctx) => jobWork(ctx, { id }));
    expect(work.checklist.map((l) => l.ok)).toEqual([null, null, true]);
    expect(await code(run((ctx) => setJobType(ctx, { id, productTypeId: randomUUID(), reason: 'No such' }), assigner))).toBe('unknown_product_type');
    // A type that comes from the model stays fixed.
    const fixed = await job();
    expect(await code(run((ctx) => setJobType(ctx, { id: fixed.id, productTypeId: scooter, reason: 'Try' }), assigner))).toBe('type_fixed');
  });

  it('keeps ticks when the checklist is reordered, shows a removed check read-only, and refuses a repeated check', async () => {
    const { id, typeId, tech } = await job();
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, tech);
    await as((ctx) => setJobChecks(ctx, { id, checks: [{ text: 'Battery', ok: true }, { text: 'Tyre', ok: false }] }));
    await run((ctx) => setChecklist(ctx, { id: typeId, items: ['Tyre', 'Battery', 'Chain'] }));
    expect((await as((ctx) => jobWork(ctx, { id }))).checklist).toEqual([
      { text: 'Tyre', ok: false, listed: true }, { text: 'Battery', ok: true, listed: true }, { text: 'Chain', ok: null, listed: true }]);
    await run((ctx) => setChecklist(ctx, { id: typeId, items: ['Battery'] }));
    expect((await as((ctx) => jobWork(ctx, { id }))).checklist).toEqual([
      { text: 'Battery', ok: true, listed: true }, { text: 'Tyre', ok: false, listed: false }]);
    expect(await code(run((ctx) => setChecklist(ctx, { id: typeId, items: ['Battery', ' battery '] })))).toBe('invalid_input');
  });

  /** A job diagnosed to `quote` with a part picked, and the service head who prices it. */
  async function quoteJob() {
    const made = await job();
    await run((ctx) => setJobParts(ctx, { id: made.id, parts: [{ itemId: made.fitting, count: 2 }] }), made.tech);
    await run((ctx) => diagnose(ctx, { id: made.id, note: 'Motor worn' }), made.tech);
    return { ...made, head: person(['jobs:read', 'estimates:read', 'estimates:write']) };
  }

  it('prices a job in quote from its picked parts, freezes it when sent, and revises it before an answer', async () => {
    const { id, fitting, head, tech } = await quoteJob();
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, head);
    const start = await as((ctx) => jobEstimate(ctx, { id }));
    expect(start).toMatchObject({ version: null, status: null, lines: [{ kind: 'part', itemId: fitting, count: 2, rate: '0' }] });
    // A service line names a service item (not stocked, the migration's service charge), a part line a catalog part.
    const charge = (await as((ctx) => serviceItems(ctx))).find((c) => c.sku === 'SERVICE-CHARGE');
    expect(charge).toBeDefined();
    const lines = [{ kind: 'part' as const, itemId: fitting, count: 2, rate: '150' as never },
      { kind: 'service' as const, itemId: charge?.itemId ?? '', count: 1, rate: '300' as never }];
    expect(await code(as((ctx) => sendEstimateNow(ctx, { id })))).toBe('empty_estimate');
    await as((ctx) => setEstimate(ctx, { id, lines }));
    expect(await as((ctx) => jobEstimate(ctx, { id }))).toMatchObject({ version: 1, status: 'draft', total: '600.00' });
    expect(await code(as((ctx) => setEstimate(ctx, { id, lines: [{ ...lines[0]!, itemId: randomUUID() }] })))).toBe('not_a_part');
    expect(await code(as((ctx) => setEstimate(ctx, { id, lines: [{ ...lines[1]!, itemId: fitting }] })))).toBe('not_a_charge');
    // The warranty mark is the job's: a client can't set it, and a warranty job's lines all cost nothing.
    expect((await as((ctx) => jobEstimate(ctx, { id }))).lines.map((l) => l.warranty)).toEqual([false, false]);
    await sys('update radcore.jobs set warranty = $1 from p where id = $2', ['warranty', id]);
    await as((ctx) => setEstimate(ctx, { id, lines }));
    expect(await as((ctx) => jobEstimate(ctx, { id }))).toMatchObject({ warranty: true, total: '0.00', lines: [{ warranty: true, rate: '0.000000' }, { warranty: true }] });
    await sys('update radcore.jobs set warranty = $1 from p where id = $2', ['non_warranty', id]);
    await as((ctx) => setEstimate(ctx, { id, lines }));
    expect(await code(run((ctx) => sendEstimateNow(ctx, { id }), tech))).toBe('not_found');
    await as((ctx) => sendEstimateNow(ctx, { id }));
    expect((await as((ctx) => jobById(ctx, { id }))).status).toBe('approval');
    expect(await as((ctx) => jobEstimate(ctx, { id }))).toMatchObject({ version: 1, status: 'sent' });
    // Sent is frozen: nothing prices it until it is revised.
    expect(await code(as((ctx) => setEstimate(ctx, { id, lines })))).toBe('wrong_status');
    await as((ctx) => reviseEstimateNow(ctx, { id }));
    expect((await as((ctx) => jobById(ctx, { id }))).status).toBe('quote');
    expect(await as((ctx) => jobEstimate(ctx, { id }))).toMatchObject({ version: 2, status: 'draft', total: '600.00' });
    await as((ctx) => sendEstimateNow(ctx, { id }));
    expect(await code(as((ctx) => answerEstimateNow(ctx, { id, version: 1, how: 'phone', answer: { result: 'approved' } })))).toBe('version_changed');
    await as((ctx) => answerEstimateNow(ctx, { id, version: 2, how: 'phone', answer: { result: 'approved' } }));
    const card = await as((ctx) => jobById(ctx, { id }));
    expect(card.status).toBe('repair');
    expect(await as((ctx) => jobEstimate(ctx, { id }))).toMatchObject({ status: 'approved', answer: { how: 'phone', reason: null } });
  });

  it('shows a job and its sent estimate to the holder of its link, who may decline it', async () => {
    const { id, fitting } = await quoteJob();
    const staff = person(['jobs:read', 'jobs:share', 'estimates:read', 'estimates:write']);
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, staff);
    await as((ctx) => setEstimate(ctx, { id, lines: [{ kind: 'part', itemId: fitting, count: 2, rate: '150' as never }] }));
    await as((ctx) => sendEstimateNow(ctx, { id }));
    expect(await code(run((ctx) => shareJobLink(ctx, { id }), person(['jobs:read'])))).toBe('not_found');
    const { id: linkId } = await as((ctx) => shareJobLink(ctx, { id }));
    const holder = (action = 'service.track'): Principal => ({ kind: 'link', linkId, action, recordId: id, permissions: [] });
    const asLink = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, holder());
    expect(await asLink((ctx) => jobByLink(ctx))).toMatchObject({ status: 'approval', estimate: { version: 1, total: '300.00', lines: [{ count: 2, amount: '300.00' }] } });
    expect(await code(run((ctx) => jobByLink(ctx), holder('sales.invoice_view')))).toBe('not_found');
    expect(await code(asLink((ctx) => declineByLink(ctx, { token: 'x'.repeat(43) as never, version: 2, reason: 'Too dear' as never })))).toBe('version_changed');
    const drawn = await sign(holder());
    await asLink((ctx) => declineByLink(ctx, { token: 'x'.repeat(43) as never, version: 1, reason: 'Too dear' as never }));
    expect((await sys('select id from radcore.files, p where id = $1', [drawn])).rows).toEqual([]);
    expect((await as((ctx) => jobById(ctx, { id }))).status).toBe('ready');
    expect(await asLink((ctx) => jobByLink(ctx))).toMatchObject({ status: 'ready', outcome: 'not_repaired', estimate: null });
    expect(await code(asLink((ctx) => declineByLink(ctx, { token: 'x'.repeat(43) as never, version: 1, reason: 'Again' as never })))).toBe('wrong_status');
  });

  it('shows the customer their job by stage, never an unsent estimate, takes photos only while awaiting diagnosis, and refuses a dead link', async () => {
    const { id, fitting, tech } = await job();
    const staff = person(['jobs:read', 'jobs:share', 'estimates:read', 'estimates:write']);
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, staff);
    const { id: linkId, token } = await as((ctx) => shareJobLink(ctx, { id }));
    const holder: Principal = { kind: 'link', linkId, action: 'service.track', recordId: id, permissions: [] };
    const asLink = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, holder, randomUUID(), fn, store);
    const view = () => asLink((ctx) => viaRoute(viewJobLink, ctx, { token: token as never }));
    const photo = { token: token as never, filename: 'a.jpg', contentType: 'image/jpeg' as const };
    expect(await view()).toMatchObject({ status: 'diagnosis', estimate: null, quotation: null, amountDue: null, canAddPhotos: true, photos: 0, receipt: { issue: 'Wobbles', itemsLeft: [] } });
    // An upload that never arrived (never confirmed) holds no place and is not counted.
    await asLink((ctx) => viaRoute(startJobPhoto, ctx, photo));
    expect((await view()).photos).toBe(0);
    for (let i = 0; i < 3; i++) {
      await asLink((ctx) => viaRoute(startJobPhoto, ctx, photo));
      await asLink((ctx) => confirmPhotosByLink(ctx));
    }
    expect(await code(asLink((ctx) => viaRoute(startJobPhoto, ctx, photo)))).toBe('too_many_files');
    expect((await view()).photos).toBe(3);
    // Priced but not sent: the customer sees no estimate, and no photos may be added once diagnosed.
    await run((ctx) => setJobParts(ctx, { id, parts: [{ itemId: fitting, count: 2 }] }), tech);
    await run((ctx) => diagnose(ctx, { id, note: 'Motor worn' }), tech);
    await as((ctx) => setEstimate(ctx, { id, lines: [{ kind: 'part', itemId: fitting, count: 2, rate: '150' as never }] }));
    expect(await view()).toMatchObject({ status: 'quote', estimate: null, quotation: null, canAddPhotos: false });
    expect(await code(asLink((ctx) => viaRoute(startJobPhoto, ctx, photo)))).toBe('wrong_status');
    await as((ctx) => sendEstimateNow(ctx, { id }));
    expect(await view()).toMatchObject({ estimate: { version: 1, total: '300.00' }, quotation: { status: 'sent', total: '300.00' }, amountDue: null });
    await sign(holder);
    await asLink((ctx) => approveByLink(ctx, { token: token as never, version: 1, name: 'A. Customer', agreed: true }));
    expect(await view()).toMatchObject({ status: 'repair', estimate: null, quotation: { status: 'approved' }, amountDue: null });
    expect((await as((ctx) => jobEstimate(ctx, { id }))).amountDue).toBeNull();
    await sys("update radcore.jobs set status = 'ready', outcome = 'repaired' from p where id = $1", [id]);
    expect(await view()).toMatchObject({ status: 'ready', amountDue: '354.00' });
    // The estimate asks the same, for the desk's dialog: null before the job is ready, and where an HSN has no rate today.
    expect((await as((ctx) => jobEstimate(ctx, { id }))).amountDue).toBe('354.00');
    const hsn = ((await sys('select hsn from radcore.items where id = $1', [fitting])).rows as { hsn: string }[])[0]?.hsn ?? '';
    const amountDue = async () => (await as((ctx) => jobEstimate(ctx, { id }))).amountDue;
    try {
      await sys("update radcore.items set hsn = '99990000' from p where id = $1", [fitting]);
      expect(await amountDue()).toBeNull();
    } finally {
      await sys('update radcore.items set hsn = $2 from p where id = $1', [fitting, hsn]);
    }
    // Nor for a declined estimate, nor a job that was not repaired.
    try {
      await sys("update radcore.estimates set status = 'declined' from p where job_id = $1", [id]);
      expect(await amountDue()).toBeNull();
    } finally {
      await sys("update radcore.estimates set status = 'approved' from p where job_id = $1", [id]);
    }
    try {
      await sys("update radcore.jobs set outcome = 'not_repaired' from p where id = $1", [id]);
      expect(await amountDue()).toBeNull();
    } finally {
      await sys("update radcore.jobs set outcome = 'repaired' from p where id = $1", [id]);
    }
    expect(await amountDue()).toBe('354.00');
    // No staff name, note or cost beyond the estimate's own figures.
    expect(JSON.stringify(await view())).not.toMatch(/technician|userId|note|cost/i);
    // A revoked link and an expired one are dead.
    const live = () => run((ctx) => linkPrincipal(ctx, token, 'service.track'), desk);
    expect(await live()).not.toBeNull();
    await as((ctx) => revokeLink(ctx, linkId));
    expect(await live()).toBeNull();
    const second = await as((ctx) => shareJobLink(ctx, { id }));
    await sys("update radcore.public_links set expires_at = now() - interval '1 day' from p where id = $1", [second.id]);
    expect(await run((ctx) => linkPrincipal(ctx, second.token, 'service.track'), desk)).toBeNull();
  });

  it('lets the holder of the link approve the estimate with a typed name and a drawn signature, kept with the version', async () => {
    const { id, fitting } = await quoteJob();
    const staff = person(['jobs:read', 'jobs:share', 'estimates:read', 'estimates:write']);
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, staff);
    await as((ctx) => setEstimate(ctx, { id, lines: [{ kind: 'part', itemId: fitting, count: 2, rate: '150' as never }] }));
    await as((ctx) => sendEstimateNow(ctx, { id }));
    const { id: linkId } = await as((ctx) => shareJobLink(ctx, { id }));
    const holder: Principal = { kind: 'link', linkId, action: 'service.track', recordId: id, permissions: [] };
    const token = 'x'.repeat(43) as never;
    expect(await code(run((ctx) => approveByLink(ctx, { token, version: 2, name: 'A. Customer', agreed: true }), holder))).toBe('version_changed');
    const approve = () => run((ctx) => viaRoute(approveJobLink, ctx, { token, version: 1, name: 'A. Customer', agreed: true }), holder);
    expect(await code(approve())).toBe('signature_missing');
    const asLink = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, holder, randomUUID(), fn, store);
    expect(await code(asLink((ctx) => viaRoute(startJobSignature, ctx, { ...drawing, version: 2 })))).toBe('version_changed');
    const { id: first } = await asLink((ctx) => viaRoute(startJobSignature, ctx, drawing));
    expect(await code(approve())).toBe('not_ready');
    // Drawn again: the first one's row goes.
    const drawn = await sign(holder);
    expect((await sys('select id from radcore.files, p where id = $1', [first])).rows).toEqual([]);
    await approve();
    expect((await sys('select f.store_key from radcore.estimates e join radcore.files f on f.id = e.signature_file_id, p where e.job_id = $1', [id])).rows)
      .toEqual([{ store_key: `job_signature/${drawn}` }]);
    expect((await as((ctx) => jobById(ctx, { id }))).status).toBe('repair');
    const { rows } = await sys('select status, answered_how, answered_name, hash is not null as hashed from radcore.estimates, p where job_id = $1', [id]);
    expect(rows).toEqual([{ status: 'approved', answered_how: 'link', answered_name: 'A. Customer', hashed: true }]);
    expect(await code(run((ctx) => approveByLink(ctx, { token, version: 1, name: 'Again', agreed: true }), holder))).toBe('wrong_status');
  });

  it('drops a signature drawn and not used when the estimate is revised', async () => {
    const { id, fitting } = await quoteJob();
    const staff = person(['jobs:read', 'jobs:share', 'estimates:read', 'estimates:write']);
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, staff);
    await as((ctx) => setEstimate(ctx, { id, lines: [{ kind: 'part', itemId: fitting, count: 1, rate: '150' as never }] }));
    await as((ctx) => sendEstimateNow(ctx, { id }));
    const { id: linkId } = await as((ctx) => shareJobLink(ctx, { id }));
    const drawn = await sign({ kind: 'link', linkId, action: 'service.track', recordId: id, permissions: [] });
    await as((ctx) => reviseEstimateNow(ctx, { id }));
    expect((await sys('select id from radcore.files, p where id = $1', [drawn])).rows).toEqual([]);
  });

  it('sends a declined estimate or a job not worth repairing to ready, not repaired', async () => {
    const declined = await quoteJob();
    const as = <T>(fn: (ctx: Ctx) => Promise<T>) => run(fn, declined.head);
    const charge = (await as((ctx) => serviceItems(ctx))).find((c) => c.sku === 'SERVICE-CHARGE');
    await as((ctx) => setEstimate(ctx, { id: declined.id, lines: [{ kind: 'service', itemId: charge?.itemId ?? '', count: 1, rate: '100' as never }] }));
    await as((ctx) => sendEstimateNow(ctx, { id: declined.id }));
    expect(answerEstimate.input.safeParse({ id: declined.id, version: 1, how: 'in_person', answer: { result: 'declined', reason: '' } }).success).toBe(false);
    await as((ctx) => answerEstimateNow(ctx, { id: declined.id, version: 1, how: 'in_person', answer: { result: 'declined', reason: 'Too dear' } }));
    const card = await as((ctx) => jobById(ctx, { id: declined.id }));
    expect(card.status).toBe('ready');
    expect(card.events.at(-1)).toMatchObject({ from: 'approval', to: 'ready', reason: 'Too dear' });
    expect(await as((ctx) => jobWork(ctx, { id: declined.id }))).toMatchObject({ outcome: 'not_repaired' });
    const scrap = await quoteJob();
    await run((ctx) => notWorthRepairing(ctx, { id: scrap.id, reason: 'Costs more than it is worth' }), scrap.head);
    expect((await run((ctx) => jobById(ctx, { id: scrap.id }), scrap.head)).status).toBe('ready');
    expect(await code(run((ctx) => notWorthRepairing(ctx, { id: scrap.id, reason: 'Again' }), scrap.head))).toBe('wrong_status');
  });

  it('refuses a job that is ready with no outcome, or an outcome before ready', async () => {
    const { id } = await job();
    const set = (status: string, outcome: string | null) => sys('update radcore.jobs set status = $1, outcome = $2 from p where id = $3', [status, outcome, id]).then(() => 'ok', () => 'refused');
    expect(await set('ready', null)).toBe('refused');
    expect(await set('quote', 'repaired')).toBe('refused');
    expect(await set('ready', 'repaired')).toBe('ok');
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
