// RAD-191 (M6-W12, ADR-011 §10): a part fitted on a warranty job is claimed from its supplier, and the supplier's credit note is booked
// against the claim: the claim shows Credited with the credit's total (GST in it). The job (catalog, taken in, estimate approved, part fitted
// from the stores into the bay) is seeded through the real services, as the app's own login, as tools/warranty-claims.test.ts does; the
// credit note's file is a ready row with its three upload calls answered, as flow-04 does for a bill.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear } from '@radcore/lib-accounts';
import { indiaDate, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { type Ctx, type Principal, Settings } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { answerEstimateNow, diagnose, fitPart, sendEstimateNow, setEstimate, setJobParts, takeIn } from '@radcore/lib-service';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';

const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const BUCKET = `http://127.0.0.1:${process.env['E2E_S3_PORT'] ?? 8333}/radcore-files`;
const u = randomBytes(3).toString('hex').toUpperCase();
const today = () => indiaDate(new Date());
const person = (keys: string[], ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const job = { number: '', part: `E2E claim part ${u}`, supplier: `E2E claim supplier ${u}` };

test.beforeAll(async () => {
  await seedCompany();
  const app = new pg.Pool({ connectionString: APP_URL, max: 3 });
  const su = new pg.Pool({ connectionString: SEED_URL, max: 1 });
  const sys = (text: string, values: unknown[] = []) => su.query(`with p as (select set_config('app.principal', 'system:e2e-seed', true)) ${text}`, values);
  const db = createDatabase(app);
  const run = <T>(as: Principal, fn: (ctx: Ctx) => Promise<T>, settings?: Settings) =>
    runInTransaction(db, { readOnly: false, isolation: 'read committed' }, as, randomUUID(), (ctx) => fn(settings === undefined ? ctx : { ...ctx, settings }));
  try {
    const catalog = person(['items:write', 'gst:write', 'parties:write', 'parties:manage', 'locations:write']);
    const { model, fitting, store, bay } = await run(catalog, async (ctx) => {
      await openFinancialYear(ctx, today());
      const { id: categoryId } = await addCategory(ctx, { name: `Claim cat ${u}` });
      const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-04-01', rate: percentString().parse('18'), source: 'E2E', note: null, reason: 'E2E' });
      const item = async (sku: string, name: string) => (await addItem(ctx, { sku: `CL-${u}-${sku}`, name, categoryId, hsn, unit: 'NOS', barcode: null, serialised: false,
        hasChassis: false })).id;
      await addParty(ctx, { name: job.supplier, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null,
        addressLine2: null, city: null, pincode: null });
      return { model: await item('M', `E2E claim model ${u}`), fitting: await item('P', job.part),
        store: (await addPlace(ctx, { code: `CS${u}`, name: `Claim parts ${u}`, kind: 'store' })).id, bay: (await addPlace(ctx, { code: `CB${u}`, name: `Claim bay ${u}`, kind: 'service_bay' })).id };
    });
    const typeId = (await sys('insert into radcore.product_types (name) select $1 from p returning id', [`Claim type ${u}`])).rows[0].id as string;
    await sys('insert into radcore.checklist_items (product_type_id, position, text) select $1, 1, $2 from p', [typeId, 'Battery']);
    await sys('insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, 12 from p', [model, typeId]);
    await sys('insert into radcore.service_parts (item_id, product_type_id) select $1, $2 from p', [fitting, typeId]);
    const sig = async () => (await sys(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'job_signature', $1, 'f.png', 'image/png', 2048, 'ready' from p returning id`, [`job_signature/${randomUUID()}`])).rows[0].id as string;
    const { id, number } = await run(person(['jobs:read', 'jobs:intake']), async (ctx) => takeIn(ctx, { partyId: null, customer: { phone: `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000)
      .padStart(9, '0')}`, name: 'Ravi Kumar', email: null, pincode: null, city: null }, itemId: model, modelText: null, productTypeId: null, serialNo: null, colour: null, issue: 'Wobbles',
      note: null, itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await sig(), receiverSignatureId: await sig() }));
    job.number = number as string;
    const tech = person(['jobs:read', 'jobs:work'], ['jobs:read', 'jobs:work']);
    await sys('update radcore.jobs set technician_id = $1, warranty = $3 from p where id = $2', [`user:${(tech as { userId: string }).userId}`, id, 'warranty']);
    await run(tech, async (ctx) => { await setJobParts(ctx, { id, parts: [{ itemId: fitting, count: 2 }] }); await diagnose(ctx, { id, note: 'Motor worn' }); });
    const head = person(['jobs:read', 'estimates:read', 'estimates:write']);
    await run(head, async (ctx) => {
      await setEstimate(ctx, { id, lines: [{ kind: 'part', itemId: fitting, count: 2, rate: '0' as never }] });
      await sendEstimateNow(ctx, { id });
      await answerEstimateNow(ctx, { id, version: 1, how: 'phone', answer: { result: 'approved' } });
    });
    await run(person([]), (ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: today(), ins: [{ itemId: fitting, locationId: store,
      qty: quantityString().parse('5'), rate: unitPriceString().parse('100'), batches: [{ batchNo: 'B1', qty: quantityString().parse('5') }] }] }));
    await run(tech, (ctx) => fitPart(ctx, { id, itemId: fitting, batches: [], serials: [] }), new Settings([{ key: 'service.parts_place', value: store }, { key: 'service.bay', value: bay }]));
  } finally {
    await app.end();
    await su.end();
  }
});

test.use({ storageState: stateFor('admin') });

test('a fitted part of a warranty job is claimed from its supplier and the supplier’s credit booked: the claim shows Credited with the total', async ({ page }) => {
  const id = randomUUID();
  const su = new pg.Client({ connectionString: SEED_URL });
  await su.connect();
  try {
    await su.query('begin');
    await su.query("set local app.principal = 'system:e2e-seed'");
    await su.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status) values ($1, 'supplier_credit', $2, 'credit.pdf', 'application/pdf', 2048, 'ready')`,
      [id, `supplier_credit/${id}`]);
    await su.query('commit');
  } finally { await su.end(); }
  await page.route('**/api/files/supplier-credit', (route) => (route.request().method() === 'POST'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, url: BUCKET, fields: { key: `supplier_credit/${id}` } }) }) : route.continue()));
  await page.route(BUCKET, (route) => route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }));
  await page.route(`**/api/files/supplier-credit/${id}/confirm`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'checking' }) }));

  await page.goto('/workshop/claims');
  await expect(page.getByRole('heading', { level: 1, name: 'Supplier warranty claims' })).toBeVisible();
  const makeClaim = async (left: number, count: string) => {
    await page.getByLabel('Fitted part').selectOption({ label: `${job.number}: ${job.part} (CL-${u}-P), ${left} of 2 left to claim` });
    await page.getByLabel('How many').fill(count);
    const supplier = page.getByRole('combobox', { name: /^Supplier/ });
    // The form keeps the supplier after a claim, and a box already holding the name searches for nothing.
    if ((await supplier.inputValue()) !== job.supplier) {
      await supplier.click();
      await supplier.fill(job.supplier);
      await page.getByRole('option', { name: new RegExp(job.supplier) }).first().click();
    }
    await page.getByRole('button', { name: 'Make the claim' }).click();
  };
  const noSideways = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // One of the two first, cancelled after a confirmation: the part is claimable again.
  await makeClaim(2, '1');
  await expectAccessible(page);
  const claim = page.getByRole('listitem').filter({ hasText: job.supplier }).filter({ hasText: 'Open' });
  await expect(claim).toHaveCount(1);
  await claim.getByRole('button', { name: 'Cancel the claim' }).click();
  await expectAccessible(page);
  await page.getByRole('dialog', { name: 'Cancel this claim?' }).getByRole('button', { name: 'Cancel the claim' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: job.supplier }).filter({ hasText: 'Cancelled' })).toHaveCount(1);
  // Then both, at a phone's width, and its credit booked.
  await page.setViewportSize({ width: 320, height: 700 });
  await makeClaim(2, '2');
  await noSideways();
  await expect(claim).toHaveCount(1);
  await claim.getByRole('button', { name: 'Book the supplier’s credit' }).click();
  await claim.getByLabel('Their credit note number').fill(`CN-${u}`);
  await claim.getByLabel('Their credit note', { exact: true }).setInputFiles({ name: 'credit.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
  await claim.getByLabel(/^Their rate for/).fill('1000');
  await noSideways();
  await claim.getByRole('button', { name: 'Book the credit' }).click();
  // 2 × 1,000.00 = 2,000.00 taxable; the supplier is unregistered, so no GST on it
  await expect(page.getByRole('listitem').filter({ hasText: `Credit note CN-${u}, ₹2,000.00` }).filter({ hasText: 'Credited' })).toHaveCount(1);
  await expectAccessible(page);
});

// The page's own handling of its list (RAD-248), with answers made up here: a second page needs more claims than a journey makes.
test('no claims is said only once known; a failed “Show more” is retried by its button and keeps the focus', async ({ page, pageProblems }) => {
  const claim = (supplier: string) => ({ id: randomUUID(), supplierId: randomUUID(), supplier, claimedOn: today(), status: 'cancelled', notes: null, lines: [], credit: null });
  const list = /\/api\/warranty-claims\?/;
  await page.route(list, (route) => route.abort());
  await page.goto('/workshop/claims');
  await expect(page.getByText('The claims couldn’t be loaded.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('No claims yet.')).toHaveCount(0);

  let failSecond = true;
  await page.unroute(list);
  await page.route(list, (route) => {
    const second = decodeURIComponent(route.request().url()).includes('"after"');
    if (second && failSecond) return route.abort();
    return route.fulfill({ json: second ? { items: [claim('Second page')], next: null } : { items: [claim('First page')], next: 'more' } });
  });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('status').filter({ hasText: '1 shown' })).toBeVisible();
  await page.getByRole('button', { name: 'Show more' }).press('Enter');
  await expect(page.getByText('More claims couldn’t be loaded.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Show more' })).toBeFocused();
  failSecond = false;
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '2 shown' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Claims' })).toBeFocused();
  // The reads stopped on purpose above.
  pageProblems.splice(0);
});
