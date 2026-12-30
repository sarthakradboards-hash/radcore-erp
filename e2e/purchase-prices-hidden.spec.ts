// RAD-232 (ADR-008 §13): purchase prices are costs. A storekeeper with purchasing:read, inward:write and inward:qc but no
// cost:read receives an order from start to finish and sees no price on any page; the admin sees every one.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole, stateFor, type Person } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const ROLE = 'stores_no_cost';
const u = randomUUID().slice(0, 6).toUpperCase();
// A made-up GSTIN: only a registered supplier's bill carries GST (RAD-267).
const first14 = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}A1Z`;
const GSTIN = `${first14}${gstinCheckChar(first14)}`;
// 2 × 12,345.00 at 18%: 24,690.00, tax 4,444.20, total 29,134 after round-off. None of them may show to the storekeeper.
const PRICES = /12,?345|24,?690|4,?444|29,?134/;
const today = () => indiaDate(new Date());
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const ids = { order: '', receipt: '' };
let keeper: Person;
let keeperApi: APIRequestContext;

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const res = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `post ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  await page.context().clearCookies();
  const a = await apiSignIn(baseURL, who.email);
  await page.context().addCookies((await a.storageState()).cookies);
  await a.dispose();
}
/** Each page is read whole: no price anywhere in its text. */
async function expectNoPrice(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(PRICES);
}

test.beforeAll(async ({ browser, baseURL }) => {
  await seedRole(ROLE, 'E2E stores, no cost', ['session:read', 'purchasing:read', 'inward:write', 'inward:qc', 'bills:write']);
  keeper = await seedPerson(ROLE, { name: `E2E Keeper ${u}` });
  keeperApi = await apiSignIn(baseURL!, keeper.email);
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const r = admin.request;
    await openYearFor(today());
    const hsn = `8501${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
    const rate = await r.put('/api/gst/rates', { data: { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E notification', note: null, reason: 'E2E: GST rate' },
      headers: { 'idempotency-key': randomUUID(), origin: origin() } });
    expect(rate.status(), await rate.text()).toBe(200);
    const { id: categoryId } = await post<{ id: string }>(r, '/item-categories', { name: `Hidden parts ${u}` });
    const { id: itemId } = await post<{ id: string }>(r, '/items', { sku: `HP-${u}`, name: `Hidden part ${u}`, categoryId, hsn, unit: 'NOS', barcode: null,
      serialised: false, hasChassis: false, purchasePrice: null });
    const store = (await post<{ id: string }>(r, '/stock/locations', { code: `HS${u}`, name: `Hidden store ${u}`, kind: 'store' })).id;
    const rejects = (await post<{ id: string }>(r, '/stock/locations', { code: `HR${u}`, name: `Hidden rejects ${u}`, kind: 'rejected' })).id;
    const supplierId = (await post<{ id: string }>(r, '/parties', { name: `Hidden supplier ${u}`, kinds: ['supplier'], gstin: GSTIN, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
    ids.order = (await post<{ id: string }>(r, '/purchasing/orders', { supplierId, businessDate: today(), expectedBy: null, notes: null,
      lines: [{ itemId, qty: '2.000', rate: '12345.00' }] })).id;
    const asked = await post<{ approvalId: string | null; versionHash: string | null }>(r, `/purchasing/orders/${ids.order}/place`, {});
    if (asked.approvalId !== null) {
      await post(owner.request, `/approvals/purchase-order/${asked.approvalId}/decision`, { decision: 'approve', versionHash: asked.versionHash });
    }
    const lineId = ((await (await r.get(`/api/purchasing/orders/${ids.order}`)).json()) as { lines: { id: string }[] }).lines[0]!.id;
    // The storekeeper receives: records the arrival and posts it, by quantity alone.
    ids.receipt = (await post<{ id: string }>(keeperApi, '/purchasing/receipts', { orderId: ids.order, businessDate: today(), locationId: store,
      rejectsLocationId: rejects, supplierRef: null, notes: null, lines: [{ orderLineId: lineId, received: '2.000' }] })).id;
  } finally {
    await admin.close();
    await owner.close();
  }
});
test.afterAll(async () => { await keeperApi?.dispose(); });

test('the storekeeper posts the receipt by quantity alone and sees no price on any page', async ({ page, baseURL }) => {
  const lineId = ((await (await keeperApi.get(`/api/purchasing/receipts/${ids.receipt}`)).json()) as { lines: { id: string }[] }).lines[0]!.id;
  await post(keeperApi, `/purchasing/receipts/${ids.receipt}/post`, { lines: [{ lineId, batches: [{ batchNo: null, accepted: '2.000', rejected: '0.000' }],
    rejectReason: null, serials: [] }] });
  await signedIn(page, baseURL!, keeper);
  for (const path of ['/purchases/orders', `/purchases/orders/${ids.order}`, '/purchases/receipts', `/purchases/receipts/${ids.receipt}`]) {
    await expectNoPrice(page, path);
  }
  // The order says plainly what is missing, and offers no way to change a price.
  await page.goto(`/purchases/orders/${ids.order}`);
  await expect(page.locator('main')).toContainText(/cost/i);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
  // Nothing is offered that leads to a refusal: no bill from the order or the receipt (the role may write bills), no print.
  for (const path of [`/purchases/orders/${ids.order}`, `/purchases/receipts/${ids.receipt}`]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create bill' })).toHaveCount(0);
    await expect(page.getByText(/^Print/)).toHaveCount(0);
  }
});

test('the admin sees every price on the same pages', async ({ page, baseURL }) => {
  const admin = await seedPerson('admin', { name: `E2E Admin ${u}` });
  await signedIn(page, baseURL!, admin);
  await page.goto(`/purchases/orders/${ids.order}`);
  await expect(page.getByText('Print (A4)')).toBeVisible();
  await expect(page.locator('main')).toContainText(/12345\.00/);
  await expect(page.locator('main')).toContainText(/29,134\.00/);
  await page.goto(`/purchases/receipts/${ids.receipt}`);
  await expect(page.locator('main')).toContainText(/24,690\.00/);
});

test('an approver without cost:read gets a link, not Review, and no amounts on Approvals', async ({ page, browser, baseURL }) => {
  await seedRole('appr_no_cost', 'E2E approves purchases, no cost', ['session:read', 'purchasing:read', 'purchasing:approve', 'bills:approve']);
  const approver = await seedPerson('appr_no_cost', { name: `E2E Blind ${u}` });
  const admin = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Buyer ${u}` })).email);
  let bigRequest = '';
  try {
    const get = async <T>(path: string) => (await (await admin.get(`/api${path}`)).json()) as T;
    const order = await get<{ supplierId: string; lines: { id: string; itemId: string }[] }>(`/purchasing/orders/${ids.order}`);
    // One order above the placer's limit, and one bill above the price tolerance: both wait.
    const big = (await post<{ id: string }>(admin, '/purchasing/orders', { supplierId: order.supplierId, businessDate: today(), expectedBy: null, notes: null,
      lines: [{ itemId: order.lines[0]!.itemId, qty: '500.000', rate: '12345.00' }] })).id;
    const asked = await post<{ approvalId: string | null }>(admin, `/purchasing/orders/${big}/place`, {});
    expect(asked.approvalId).not.toBeNull();
    bigRequest = asked.approvalId!;
    const receiptLineId = (await get<{ lines: { id: string }[] }>(`/purchasing/receipts/${ids.receipt}`)).lines[0]!.id;
    const bill = await post<{ id: string }>(admin, '/purchasing/bills', { supplierId: order.supplierId, businessDate: today(), supplierInvoiceNumber: `PH-${u}`,
      supplierInvoiceDate: today(), supplierGstin: GSTIN, statedTotal: '47200.00', fileId: await seedReadyFile('purchase_bill'), notes: null,
      lines: [{ kind: 'goods', poLineId: order.lines[0]!.id, receiptLineId, qty: '2.000', rate: '20000.00' }] });
    expect((await post<{ status: string }>(admin, `/purchasing/bills/${bill.id}/post`, {})).status).toBe('pending_approval');
  } finally {
    await admin.dispose();
  }
  await signedIn(page, baseURL!, approver);
  await page.goto('/approvals');
  for (const table of ['Purchase orders to approve', 'Purchase bills to approve']) {
    const row = page.getByRole('table', { name: table }).getByRole('row').filter({ hasText: `Hidden supplier ${u}` });
    await expect(row.getByRole('link', { name: /^Open: / })).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(0);
    // Money is always written with paise; none is here.
    await expect(row).not.toContainText(/\d\.\d{2}/);
  }
  // The order is not left waiting for another spec to find. The owner's seeded session is old enough to decide it.
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    await post(owner.request, `/approvals/purchase-order/${bigRequest}/decision`, { decision: 'reject', reason: 'E2E: tidying up' });
  } finally { await owner.close(); }
});
