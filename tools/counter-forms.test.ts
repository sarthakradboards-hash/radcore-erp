// RAD-181 (M6-W2; ADR-011 §2, §7) on a real PostgreSQL, as the runtime login: the customer's own form is stored as an
// `at_counter` job with no number, party or technician; "Receive device" makes it a received, numbered job; "discard"
// deletes it; a form nobody received is swept after service.counter_form_hours.
import { randomBytes, randomUUID } from 'node:crypto';
import { percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, linkPrincipal, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { counterForms, discardForm, receiveForm, setTechnician, sweepCounterForms } from '@radcore/lib-service';
import { addFormFile, confirmFiles, takeCounterForm } from '../packages/lib-service/src/services/counter.ts';
import { COUNTER_FORM_LINK } from '../packages/lib-service/src/contract-counter.ts';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const mobile = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the counter form tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('the counter form', { timeout: 60_000 }, () => {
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
  const publicDoor: Principal = { kind: 'system', name: 'public', permissions: [] };
  const head: Principal = { kind: 'user', userId: randomUUID(), permissions: ['jobs:read', 'jobs:intake', 'jobs:assign', 'jobs:work'], ownScope: [] };
  const file = async (kind: 'job_signature') => (await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
    insert into radcore.files (kind, store_key, filename, content_type, size, status) select $1, $2, 'f.png', 'image/png', 2048, 'ready'
    from p returning id`, [kind, `${kind}/${randomUUID()}`]))?.id ?? '';
  const user = async () => (await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
    insert into radcore.users (email, display_name, role, status, password_hash) select $1, $2, 'technician', 'active', 'x' from p returning id`,
  [`${tag()}@example.test`, `Tech ${tag()}`]))?.id ?? '';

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
    return { itemId, typeId: type?.id ?? '' };
  }
  const form = (itemId: string, phone = mobile()) => ({ name: 'Asha Rao', phone, email: null, city: 'Pune', pincode: '411001', itemId, modelText: null,
    productTypeId: null, serialNo: `SN-${tag()}`, colour: null, issue: 'Won’t power on', captcha: 'token' });
  const submit = (f: ReturnType<typeof form>, passed = true) => as(publicDoor, (ctx) => takeCounterForm(ctx, f, { before: passed }));
  const mine = async (phone: string) => (await as(head, (ctx) => counterForms(ctx))).forms.find((f) => f.phone === phone);

  it('stores a form with no number, party or technician, and refuses a failed captcha and a model we do not service', async () => {
    const { itemId } = await setup();
    const f = form(itemId);
    expect(await code(submit(f, false))).toBe('captcha_failed');
    expect(await code(submit({ ...f, itemId: randomUUID() }))).toBe('not_a_model');
    const { reference } = await submit(f);
    expect(reference).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    const listed = await mine(f.phone);
    expect(listed).toMatchObject({ reference, name: 'Asha Rao', issue: 'Won’t power on', itemId });
    expect(await one('select number, party_id, technician_id, status from radcore.jobs where id = $1', [listed?.id])).toMatchObject({
      number: null, party_id: null, technician_id: null, status: 'at_counter' });
  });

  it('receives a form as a numbered job with a technician, clears its customer details, and receives it once', async () => {
    const { itemId, typeId } = await setup();
    const tech = await user();
    await as(head, (ctx) => setTechnician(ctx, { userId: tech, active: true, productTypeIds: [typeId] }));
    const f = form(itemId);
    await submit(f);
    const id = (await mine(f.phone))?.id ?? '';
    const body = { id, partyId: null, customer: { phone: f.phone, name: f.name, email: null, pincode: '411001', city: 'Pune' }, itemId, modelText: null,
      productTypeId: null, serialNo: f.serialNo, colour: null, issue: f.issue, note: null, itemsLeft: [], warranty: 'non_warranty' as const,
      warrantyReason: null, photoIds: [], customerSignatureId: await file('job_signature'), receiverSignatureId: await file('job_signature') };
    const got = await as(head, (ctx) => receiveForm(ctx, body));
    expect(got.id).toBe(id);
    expect(got.number).toMatch(/^S\d{3,}$/);
    expect(got.technician).not.toBeNull();
    expect(await one('select status from radcore.jobs where id = $1', [id])).toMatchObject({ status: 'diagnosis' });
    expect(await one('select 1 as x from radcore.counter_form_details where job_id = $1', [id])).toBeUndefined();
    expect(await mine(f.phone)).toBeUndefined();
    expect(await code(as(head, (ctx) => receiveForm(ctx, body)))).toBe('not_found');
  });

  it('discards a form by deleting it, and only a form', async () => {
    const { itemId } = await setup();
    const f = form(itemId);
    await submit(f);
    const id = (await mine(f.phone))?.id ?? '';
    await as(head, (ctx) => discardForm(ctx, { id }));
    expect(await one('select 1 as x from radcore.jobs where id = $1', [id])).toBeUndefined();
    expect(await code(as(head, (ctx) => discardForm(ctx, { id })))).toBe('not_found');
  });

  it('lets the form’s token upload at most 3 photos and 1 signature, rows written at presign, for that form only', async () => {
    const { itemId } = await setup();
    const f = form(itemId);
    const { token } = await submit(f);
    const id = (await mine(f.phone))?.id ?? '';
    const store = { presignUpload: (kind: string) => Promise.resolve({ key: `${kind}/${randomUUID()}`, url: 'http://localhost/up', fields: {} }) } as unknown as FileStore;
    const holder = await as(publicDoor, async (ctx) => (await linkPrincipal(ctx, token, COUNTER_FORM_LINK)) as Principal);
    expect(await as(publicDoor, async (ctx) => linkPrincipal(ctx, token, 'service.other'))).toBeNull();
    const asLink = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, holder, randomUUID(), fn, store);
    const photo = { filename: 'a.jpg', contentType: 'image/jpeg' };
    for (let i = 0; i < 3; i++) await asLink((ctx) => addFormFile(ctx, photo, 'photo'));
    expect(await code(asLink((ctx) => addFormFile(ctx, photo, 'photo')))).toBe('too_many_files');
    await asLink((ctx) => addFormFile(ctx, { filename: 's.png', contentType: 'image/png' }, 'signature'));
    expect(await code(asLink((ctx) => addFormFile(ctx, { filename: 's.png', contentType: 'image/png' }, 'signature')))).toBe('too_many_files');
    expect((await su.query('select position from radcore.job_photos where job_id = $1 order by position', [id])).rows.map((r: { position: number }) => r.position)).toEqual([0, 1, 2]);
    const fileIds = (await su.query('select file_id from radcore.job_photos where job_id = $1 union select file_id from radcore.job_signatures where job_id = $1', [id]))
      .rows.map((r: { file_id: string }) => r.file_id);
    expect(fileIds).toHaveLength(4);
    // The confirm queues each file's check as a staged one.
    await asLink(confirmFiles);
    expect((await su.query("select data from radcore.jobs_outbox where name = 'platform.file-check' and data->>'id' = any($1::text[])", [fileIds])).rows)
      .toEqual(fileIds.map(() => ({ data: expect.objectContaining({ staged: true }) })));
    await as(head, (ctx) => discardForm(ctx, { id }));
    // The form's files' rows go with it, not left pointing at removed objects.
    expect((await su.query('select count(*)::int as n from radcore.files where id = any($1::uuid[])', [fileIds])).rows[0]).toMatchObject({ n: 0 });
    expect(await code(asLink((ctx) => addFormFile(ctx, photo, 'photo')))).toBe('not_found');
  });

  it('receives a form with the customer’s own photo and signature, whose files take their record keys', async () => {
    const { itemId } = await setup();
    const f = form(itemId);
    const { token } = await submit(f);
    const id = (await mine(f.phone))?.id ?? '';
    const store = { presignUpload: (kind: string) => Promise.resolve({ key: `${kind}/${randomUUID()}`, url: 'http://localhost/up', fields: {} }) } as unknown as FileStore;
    const holder = await as(publicDoor, async (ctx) => (await linkPrincipal(ctx, token, COUNTER_FORM_LINK)) as Principal);
    const asLink = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, holder, randomUUID(), fn, store);
    const photo = await asLink((ctx) => addFormFile(ctx, { filename: 'a.jpg', contentType: 'image/jpeg' }, 'photo'));
    const sign = await asLink((ctx) => addFormFile(ctx, { filename: 's.png', contentType: 'image/png' }, 'signature'));
    const body = { id, partyId: null, customer: { phone: f.phone, name: f.name, email: null, pincode: '411001', city: 'Pune' }, itemId, modelText: null,
      productTypeId: null, serialNo: f.serialNo, colour: null, issue: f.issue, note: null, itemsLeft: [], warranty: 'non_warranty' as const,
      warrantyReason: null, photoIds: [], customerSignatureId: null, receiverSignatureId: await file('job_signature') };
    // Still pending (never confirmed or checked): the receive is refused and nothing is rekeyed.
    expect(await code(as(head, (ctx) => receiveForm(ctx, body)))).toBe('not_ready');
    expect(await one('select store_key from radcore.files where id = $1', [photo.id])).not.toMatchObject({ store_key: `job_photo/${photo.id}` });
    // A second customer signature beside the drawn one is refused on its field.
    expect(await code(as(head, (ctx) => receiveForm(ctx, { ...body, customerSignatureId: randomUUID() })))).toBe('invalid_input');
    const setStatus = (status: string, ids: string[]) => su.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.files set status = $1, size = case when $1 = 'ready' then 2048 else size end from p where id = any($2::uuid[])`, [status, ids]);
    await setStatus('ready', [photo.id]);
    await setStatus('refused', [sign.id]);
    expect(await code(as(head, (ctx) => receiveForm(ctx, body)))).toBe('upload_refused');
    await setStatus('ready', [photo.id, sign.id]);
    await as(head, (ctx) => receiveForm(ctx, body));
    expect(await one('select store_key from radcore.files where id = $1', [photo.id])).toMatchObject({ store_key: `job_photo/${photo.id}` });
    expect((await su.query('select signer from radcore.job_signatures where job_id = $1 order by signer', [id])).rows.map((r: { signer: string }) => r.signer))
      .toEqual(['customer', 'receiver']);
  });

  it('sweeps a form older than the setting and keeps a newer one', async () => {
    const { itemId } = await setup();
    const [old, fresh] = [form(itemId), form(itemId)];
    await submit(old);
    await submit(fresh);
    const oldId = (await mine(old.phone))?.id ?? '';
    // The audit engine's trigger keeps created_at as it was, so the owner backdates it with triggers off.
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local session_replication_role = replica");
      await c.query("update radcore.counter_form_details set created_at = now() - interval '30 hours' where job_id = $1", [oldId]);
      await c.query('commit');
    } finally {
      c.release();
    }
    await as({ kind: 'system', name: 'counter-forms-sweep', permissions: [] }, (ctx) => sweepCounterForms(ctx));
    expect(await mine(old.phone)).toBeUndefined();
    expect(await mine(fresh.phone)).toBeDefined();
  });
});
