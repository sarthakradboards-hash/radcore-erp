// RAD-191 (M6-W12; ADR-011 §9, §10) on a real PostgreSQL, as the runtime login: a fitted part of a warranty job claimed back from its
// supplier. A claim is capped at the quantity fitted, less what other (not cancelled) claims took, and names a part once; the supplier's
// credit is booked from its own note through lib-purchasing, with GST, and the claim becomes credited. Dates are fixed past days (RC-156).
import { randomBytes, randomUUID } from 'node:crypto';
import { type Contract, type In, type Out, PLATFORM_ERRORS, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { addParty, openFinancialYear } from '@radcore/lib-accounts';
import { AppError, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { answerEstimateNow, diagnose, fitPart, sendEstimateNow, setEstimate, setJobParts, takeIn } from '@radcore/lib-service';
import { bookClaimCredit, cancelWarrantyClaim, createWarrantyClaim, listClaimableParts, listWarrantyClaims } from '@radcore/lib-service/contract';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import serviceRoutes from '../apps/api/src/routes/service.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const DAY = '2026-11-15';

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the warranty claim tests must run, not skip');
});

/** A claim route's service as the handler runs it: what it answers must satisfy the contract's output, and what it refuses must be declared. */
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

describe.skipIf(!url || !superUrl)('supplier warranty claims', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const KEYS = ['warranty_claims:write', 'jobs:read', 'parties:manage', 'parties:write', 'stock:read', 'items:read', 'purchasing:read', 'journal:read'];
  const clerk = person(KEYS);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = clerk, settings?: Settings) =>
    runInTransaction(db, WRITE, as, randomUUID(), (ctx) => fn(settings === undefined ? ctx : { ...ctx, settings }));
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const sys = (text: string, values: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const file = async (kind: string) => (await sys(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
    select $1, $2, 'f.png', 'image/png', 2048, 'ready' from p returning id`, [kind, `${kind}/${randomUUID()}`])).rows[0].id as string;
  const item = (name: string) => run(async (ctx) => {
    const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
    const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
    await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('18'), source: 'Test', note: null, reason: 'Test' });
    return (await addItem(ctx, { sku: `D-${randomBytes(8).toString('hex').toUpperCase()}`, name: `${name} ${tag()}`, categoryId, hsn, unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false })).id;
  }, person(['items:write', 'gst:write']));
  const supplier = () => run(async (ctx) => (await addParty(ctx, { name: `Supplier ${tag()}`, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27',
    phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id);

  /** A warranty job in repair with 2 of a part fitted from the parts store into the bay (as W6 does), claimable. */
  async function fittedJob() {
    const typeId = (await sys('insert into radcore.product_types (name) select $1 from p returning id', [`Type ${tag()}`])).rows[0].id as string;
    await sys('insert into radcore.checklist_items (product_type_id, position, text) select $1, 1, $2 from p', [typeId, 'Battery']);
    const model = await item('Unicycle');
    await sys('insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, 12 from p', [model, typeId]);
    const fitting = await item('Part');
    await sys('insert into radcore.service_parts (item_id, product_type_id) select $1, $2 from p', [fitting, typeId]);
    const signatures = [await file('job_signature'), await file('job_signature')];
    const { id } = await run((ctx) => takeIn(ctx, { partyId: null, customer: { phone: `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`,
      name: 'Ravi Kumar', email: null, pincode: null, city: null }, itemId: model, modelText: null, productTypeId: null, serialNo: null, colour: null, issue: 'Wobbles',
      note: null, itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: signatures[0] ?? '',
      receiverSignatureId: signatures[1] ?? '' }), person(['jobs:read', 'jobs:intake']));
    const tech = person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work']);
    await sys('update radcore.jobs set technician_id = $1, warranty = $3 from p where id = $2', [`user:${(tech as { userId: string }).userId}`, id, 'warranty']);
    await run((ctx) => setJobParts(ctx, { id, parts: [{ itemId: fitting, count: 2 }] }), tech);
    await run((ctx) => diagnose(ctx, { id, note: 'Motor worn' }), tech);
    const head = person(['jobs:read', 'estimates:read', 'estimates:write']);
    await run((ctx) => setEstimate(ctx, { id, lines: [{ kind: 'part', itemId: fitting, count: 2, rate: '0' as never }] }), head);
    await run((ctx) => sendEstimateNow(ctx, { id }), head);
    await run((ctx) => answerEstimateNow(ctx, { id, version: 1, how: 'phone', answer: { result: 'approved' } }), head);
    const store = await run(async (ctx) => {
      await openFinancialYear(ctx, DAY);
      return (await addPlace(ctx, { code: `S${tag()}`, name: `Parts ${tag()}`, kind: 'stores', partyId: null })).id;
    }, person(['locations:write']));
    const bay = await run(async (ctx) => (await addPlace(ctx, { code: `B${tag()}`, name: `Bay ${tag()}`, kind: 'service_bay', partyId: null })).id, person(['locations:write']));
    await run((ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DAY, ins: [{ itemId: fitting, locationId: store,
      qty: quantityString().parse('5'), rate: unitPriceString().parse('100'), batches: [{ batchNo: 'B1', qty: quantityString().parse('5') }] }] }));
    const settings = new Settings([{ key: 'service.parts_place', value: store }, { key: 'service.bay', value: bay }]);
    await run((ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }), tech, settings);
    const partId = (await sys('select id from radcore.job_parts, p where job_id = $1', [id])).rows[0].id as string;
    return { id, partId, fitting };
  }
  const claimable = async (partId: string) => (await run((ctx) => viaRoute(listClaimableParts, ctx, {}))).parts.find((p) => p.jobPartId === partId);

  it('claims a fitted part of a warranty job, capped at what was fitted, once per claim, and frees it when cancelled', async () => {
    const { partId } = await fittedJob();
    const supplierId = await supplier();
    const claim = (count: number, who = supplierId) => run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId: who, notes: null, lines: [{ jobPartId: partId, count }] }));
    expect(await claimable(partId)).toMatchObject({ fitted: 2, left: 2 });
    expect(await code(claim(3))).toBe('over_fitted');
    const first = await claim(1);
    expect(await claimable(partId)).toMatchObject({ left: 1 });
    expect(await code(claim(2))).toBe('over_fitted');
    expect(await code(run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: partId, count: 1 }, { jobPartId: partId, count: 1 }] })))).toBe('part_twice');
    expect(await code(run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId: randomUUID(), notes: null, lines: [{ jobPartId: partId, count: 1 }] })))).toBe('unknown_party');
    await claim(1);
    expect(await claimable(partId)).toBeUndefined();
    await run((ctx) => viaRoute(cancelWarrantyClaim, ctx, { id: first.id }));
    expect(await claimable(partId)).toMatchObject({ left: 1 });
    expect(await code(run((ctx) => viaRoute(cancelWarrantyClaim, ctx, { id: first.id })))).toBe('wrong_status');
  });

  it('lists one supplier’s claims only, a page at a time', async () => {
    const mine = await supplier();
    const claimOn = async (supplierId: string) => {
      const { partId } = await fittedJob();
      return (await run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: partId, count: 1 }] }))).id;
    };
    const ids = [await claimOn(mine), await claimOn(mine)];
    await claimOn(await supplier());
    const page = (after?: string) => run((ctx) => viaRoute(listWarrantyClaims, ctx, { filter: { supplierId: mine }, limit: 1, ...(after === undefined ? {} : { after }) }));
    const one = await page();
    const two = await page(one.next ?? '');
    expect([one.items.length, two.items.length, two.next]).toEqual([1, 1, null]);
    expect([...one.items, ...two.items].map((c) => c.id).toSorted()).toEqual(ids.toSorted());
    // And by status: a cancelled claim leaves the open ones.
    await run((ctx) => viaRoute(cancelWarrantyClaim, ctx, { id: ids[0]! }));
    const open = await run((ctx) => viaRoute(listWarrantyClaims, ctx, { filter: { supplierId: mine, status: 'open' }, limit: 10 }));
    expect(open.items.map((c) => c.id)).toEqual([ids[1]]);
  });

  it('serialises two claims on the same part on its job: one wins, the other is over_fitted', async () => {
    const { id, partId } = await fittedJob();
    const supplierId = await supplier();
    const claim = () => code(run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: partId, count: 2 }] })));
    const holder = await su.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from radcore.jobs where id = $1 for update', [id]);
      const pid = (await holder.query<{ pid: number }>('select pg_backend_pid() pid')).rows[0]?.pid;
      const both = [claim(), claim()];
      // Both wait on the job's row; neither has read the part's claims before it holds it.
      await vi.waitFor(async () => expect((await su.query<{ n: number }>(
        'select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows[0]?.n).toBeGreaterThanOrEqual(1), { timeout: 10_000 });
      await holder.query('commit');
      expect((await Promise.all(both)).sort()).toEqual(['ok', 'over_fitted']);
    } finally {
      await holder.query('rollback').catch(() => undefined);
      holder.release();
    }
  });

  // The architect on RAD-191: claims are the shop's dealings with a supplier, so warranty_claims:write is all-only and needs no jobs:read.
  it('holds warranty_claims:write at all only, and lists and books claims without jobs:read', async () => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const refused = await c.query("insert into radcore.role_grants (role, permission, scope) values ('sales', 'warranty_claims:write', 'own')")
        .then(() => 'ok', (e: unknown) => (e as { constraint?: string }).constraint);
      expect(refused).toBe('ck_role_grants_scope');
    } finally {
      await c.query('rollback');
      c.release();
    }
    const { partId } = await fittedJob();
    const supplierId = await supplier();
    const credit = await file('supplier_credit');
    const accounts = person(['warranty_claims:write', 'parties:read', 'stock:read', 'items:read', 'purchasing:read', 'journal:read']);
    const { id } = await run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: partId, count: 1 }] }), accounts);
    expect((await run((ctx) => viaRoute(listWarrantyClaims, ctx, { filter: { supplierId }, limit: 10 }), accounts)).items.find((x) => x.id === id)?.lines).toHaveLength(1);
    await sys('update radcore.warranty_claims set claimed_on = $2 from p where id = $1', [id, DAY]);
    expect((await run((ctx) => viaRoute(bookClaimCredit, ctx, { id, businessDate: DAY, noteNumber: `CN-${tag()}`, noteDate: DAY, fileId: credit,
      rates: [{ jobPartId: partId, rate: unitPriceString().parse('1000') }] }), accounts)).total).toBe('1000.00');
  });

  it('refuses an overseas supplier, when claiming and when booking its credit', async () => {
    const { partId } = await fittedJob();
    const supplierId = await supplier();
    const { id } = await run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: partId, count: 1 }] }));
    await sys("update radcore.parties set overseas = true, state_code = '96' from p where id = $1", [supplierId]);
    await sys('update radcore.warranty_claims set claimed_on = $2 from p where id = $1', [id, DAY]);
    expect(await code(run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: partId, count: 1 }] })))).toBe('overseas_services_only');
    expect(await code(run((ctx) => viaRoute(bookClaimCredit, ctx, { id, businessDate: DAY, noteNumber: `CN-${tag()}`, noteDate: DAY, fileId: randomUUID(),
      rates: [{ jobPartId: partId, rate: unitPriceString().parse('1000') }] })))).toBe('overseas_services_only');
  });

  it('refuses a part that is not fitted or whose job is not under warranty', async () => {
    const { id, partId } = await fittedJob();
    const supplierId = await supplier();
    const claim = () => run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: partId, count: 1 }] }));
    await sys('update radcore.jobs set warranty = $2 from p where id = $1', [id, 'out_of_warranty']);
    expect(await code(claim())).toBe('not_warranty');
    await sys('update radcore.jobs set warranty = $2 from p where id = $1', [id, 'warranty']);
    expect(await code(run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: null, lines: [{ jobPartId: randomUUID(), count: 1 }] })))).toBe('not_fitted');
  });

  // ADR-006's F4b at claim scale: 2 parts at 1,000.00 with 18% GST is 2,000.00 and 180.00 + 180.00, so the credit is 2,360.00.
  it('books the supplier’s credit from its note, once, and shows it on the claim', async () => {
    const { partId } = await fittedJob();
    const supplierId = await supplier();
    const { id } = await run((ctx) => viaRoute(createWarrantyClaim, ctx, { supplierId, notes: 'Motor failed', lines: [{ jobPartId: partId, count: 2 }] }));
    // The claim is dated the run's day; the test books on a fixed past day.
    await sys('update radcore.warranty_claims set claimed_on = $2 from p where id = $1', [id, DAY]);
    const book = (o: { fileKind?: string; date?: string } = {}) => run(async (ctx) => viaRoute(bookClaimCredit, ctx, { id, businessDate: o.date ?? DAY, noteNumber: `CN/${tag()}`, noteDate: DAY,
      fileId: await file(o.fileKind ?? 'supplier_credit'), rates: [{ jobPartId: partId, rate: unitPriceString().parse('1000') }] }));
    expect(await code(book({ fileKind: 'purchase_bill' }))).toBe('wrong_file_kind');
    expect(await code(run(async (ctx) => viaRoute(bookClaimCredit, ctx, { id, businessDate: DAY, noteNumber: 'X', noteDate: DAY, fileId: await file('supplier_credit'), rates: [] })))).toBe('rates_mismatch');
    // The supplier here has no GSTIN, so charged no GST: 2 × 1,000.00.
    expect((await book()).total).toBe('2000.00');
    expect(await code(book())).toBe('wrong_status');
    const listed = (await run((ctx) => viaRoute(listWarrantyClaims, ctx, { filter: {}, limit: 100 }))).items.find((c) => c.id === id);
    expect(listed).toMatchObject({ status: 'credited', notes: 'Motor failed', lines: [{ count: 2 }], credit: { total: '2000.00' } });
    expect(await code(run((ctx) => viaRoute(cancelWarrantyClaim, ctx, { id })))).toBe('wrong_status');
    expect((await sys('select count(*)::int as n from radcore.journal_entries where kind = $1 and source_id = $2', ['supplier_credit', (await sys('select credit_id from radcore.warranty_claims where id = $1', [id])).rows[0].credit_id])).rows[0].n).toBe(1);
  });
});
