// The buying journey (RAD-145, M4), in a real browser: accounts drafts a purchase order, and placing it asks for approval (the placing limit starts
// at 5,000, and this order is over it); an admin, a different person, approves it from the approvals screen, which places it; stores records the arrival
// against it, and QC splits it into accepted and rejected, which posts the receipt and moves the goods: the accepted into the sellable place,
// the rejects into the rejects place. One person per step, each signed in as their built-in role, and every test ends with the books check (RAD-95).
// Then the supplier's bills: the match view, one posted at once within the tolerance, one past it approved by someone else. Last, the rejects go
// back to the supplier: the supplier billed them too, so the return is settled on a debit note applied to that bill. Then accounts pays the supplier what is
// left on the bills, through Record a payment, and applies it to the first two bills, one from the screen it was recorded on and one from the payment's own page; last, the return is cancelled, which puts the debit note's bill back to owing.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear } from '@radcore/lib-accounts';
import { indiaDate, percentString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import pg from 'pg';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore } from './more.ts';
import { seedCompany, stateFor } from './people.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
const today = () => indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const u = randomBytes(3).toString('hex').toUpperCase();

// What the journey buys: two items from a supplier in the company's own state (Maharashtra, 27, so CGST and SGST), received into a store, with
// a place of the rejects kind beside it.
const SUPPLIER = { name: `Supplier ${u} Traders`, id: '' };
// A made-up GSTIN: only a registered supplier's bill carries GST (RAD-267).
const first14 = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}A1Z`;
const GSTIN = `${first14}${gstinCheckChar(first14)}`;
const ITEMS = [
  { name: `Buy charger ${u}`, sku: `BC-${u}`, qty: 10, rate: '500.00', id: '' },
  { name: `Buy battery ${u}`, sku: `BB-${u}`, qty: 4, rate: '1000.00', id: '' },
];
const PLACES = { store: { name: `Buy store ${u}`, id: '' }, rejects: { name: `Buy rejects ${u}`, id: '' } };

// Handed from one step to the next (the steps run in order, in one worker).
const run = { poUrl: '', poNumber: '', receiptUrl: '', receiptNumber: '' };

const fact = (page: Page, term: string) => page.locator('dl[aria-label]').filter({ has: page.locator('dt', { hasText: term }) }).locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const dialog = (page: Page) => page.getByRole('dialog');
const btn = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const status = (page: Page, text: string | RegExp) => page.getByRole('status').filter({ hasText: text });
const bar = (page: Page) => page.getByRole('list', { name: 'Where it is' });
const lineSet = (page: Page, n: number) => page.getByRole('group', { name: new RegExp(`^Line ${n}\\b`) });
async function pick(page: Page, label: RegExp, text: string, within: Locator | Page = page) {
  const c = within.getByRole('combobox', { name: label });
  await c.click();
  await c.fill(text);
  await page.getByRole('option', { name: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().click();
}
/** One call to the API as the person `request` is signed in as. */
async function api<T>(request: APIRequestContext, path: string): Promise<T> {
  const res = await request.get(`/api${path}`);
  expect(res.status(), `get ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async () => {
  await seedCompany();
  const pool = new pg.Pool({ connectionString: APP_URL, max: 3 });
  try {
    const staff: Principal = { kind: 'user', userId: randomUUID(), ownScope: [],
      permissions: ['parties:write', 'parties:manage', 'parties:contact', 'suppliers:contact', 'items:write', 'locations:write', 'gst:write', 'cost:read'] };
    await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, staff, randomUUID(), async (ctx: Ctx) => {
      await openFinancialYear(ctx, today());
      const { id } = await addParty(ctx, { name: SUPPLIER.name, kinds: ['supplier'], gstin: GSTIN, pan: null, composition: false, stateCode: '27',
        phone: '9876501234', email: `buy.${u.toLowerCase()}@example.test`, addressLine1: '3 Mill Road', addressLine2: 'Camp', city: 'Pune', pincode: '411001' });
      SUPPLIER.id = id;
      const { id: categoryId } = await addCategory(ctx, { name: `Buy cat ${u}` });
      const hsn = `8507${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-04-01', rate: percentString().parse('18'), source: 'E2E', note: null, reason: 'E2E' });
      for (const i of ITEMS) {
        i.id = (await addItem(ctx, { sku: i.sku, name: i.name, categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
      }
      PLACES.store.id = (await addPlace(ctx, { code: `BS${u}`, name: PLACES.store.name, kind: 'store' })).id;
      PLACES.rejects.id = (await addPlace(ctx, { code: `BR${u}`, name: PLACES.rejects.name, kind: 'rejected' })).id;
    });
  } finally { await pool.end(); }
});

test.describe('accounts, ordering', () => {
  test.use({ storageState: stateFor('accounts') });

  test('drafts a purchase order for the supplier, and placing it asks for approval: the order is over the limit', async ({ page }) => {
    await page.goto('/purchases/orders/new');
    await pick(page, /^Supplier/, SUPPLIER.name);
    for (const [n, item] of ITEMS.entries()) {
      if (n > 0) await btn(page, 'Add a line').click();
      await pick(page, /^Item/, item.name, lineSet(page, n + 1));
      await lineSet(page, n + 1).getByLabel('Quantity').fill(String(item.qty));
      await lineSet(page, n + 1).getByLabel(/^Rate/).fill(item.rate);
    }
    await expectAccessible(page);
    await btn(page, 'Save the draft').click();
    await expect(page).toHaveURL(/\/purchases\/orders\/[0-9a-f-]{36}$/);
    run.poUrl = new URL(page.url()).pathname;
    await expect(page.getByRole('heading', { level: 1, name: 'Draft purchase order' })).toBeVisible();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (now)', 'Placed', 'Closed']);
    await expect(fact(page, 'Supplier')).toHaveText(SUPPLIER.name);
    await btn(page, 'Confirm order').click();
    await dialog(page).getByRole('button', { name: 'Confirm order' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(status(page, 'Above your limit, so it’s waiting for approval').first()).toBeAttached();
    await expect(page.getByText('This purchase order is at or above its placer’s limit and waits for someone else’s approval.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Draft purchase order' })).toBeVisible();
    await expectAccessible(page);
  });
});

test.describe('admin, approving', () => {
  test.use({ storageState: stateFor('admin') });

  test('the approvals screen lists the request with the supplier and the total with GST; approving it places the order', async ({ page }) => {
    await page.goto('/purchases/approvals');
    await expect(page.getByRole('heading', { level: 1, name: 'Purchase order approvals' })).toBeVisible();
    // A draft has no number yet, so this journey's request is picked by the link to its order: others may be waiting too.
    await page.getByRole('row').filter({ has: page.locator(`a[href="${run.poUrl}"]`) }).getByRole('button', { name: /^Review the purchase order/ }).click();
    await expect(page.getByText(SUPPLIER.name).first()).toBeVisible({ timeout: 15_000 });
    // 10 x 500.00 + 4 x 1,000.00 = 9,000.00 taxable, 18% GST: 10,620.00
    await expect(page.getByText('₹10,620.00').first()).toBeVisible();
    await expectAccessible(page);
    await btn(page, 'Approve and place').first().click();
    await dialog(page).getByRole('button', { name: 'Approve and place' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(status(page, 'Approved and placed').first()).toBeAttached();
  });
});

test.describe('accounts, looking at the order', () => {
  test.use({ storageState: stateFor('accounts') });

  test('the order is placed now: it draws its number and carries CGST and SGST', async ({ page }) => {
    await page.goto(run.poUrl);
    await expect(page.getByRole('heading', { level: 1, name: /^Purchase order \S+/ })).toBeVisible();
    run.poNumber = (await page.getByRole('heading', { level: 1 }).innerText()).replace('Purchase order ', '').trim();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (done)', 'Placed (now)', 'Closed']);
    await expect(fact(page, 'Supplier')).toHaveText(SUPPLIER.name);
    await expect(fact(page, 'Taxable value')).toHaveText('₹9,000.00');
    await expect(fact(page, 'CGST')).toHaveText('₹810.00');
    await expect(fact(page, 'SGST')).toHaveText('₹810.00');
    await expect(fact(page, 'IGST')).toHaveText('₹0.00');
    await expect(fact(page, 'Total').last()).toHaveText('₹10,620.00');
    await expectAccessible(page);
  });
});

test.describe('stores, receiving', () => {
  test.use({ storageState: stateFor('stores') });

  test('records the arrival against the order: its lines come in with what is left to come, into the store and the rejects place', async ({ page }) => {
    const places = (u: URL) => u.pathname === '/api/stock/locations';
    await page.route(places, (route) => route.abort('aborted'));
    await page.goto('/purchases/receipts/new');
    // A dropped read of the places says so, and "Try again" keeps what was typed.
    await page.getByLabel(/^Supplier’s challan/).fill(`DC-${u}`);
    await page.unroute(places);
    await btn(page, 'Try again').click();
    await expect(page.getByLabel('Accepted goods go to').getByRole('option', { name: PLACES.store.name })).toBeAttached();
    await expect(page.getByLabel(/^Supplier’s challan/)).toHaveValue(`DC-${u}`);
    await pick(page, /^Purchase order$/, run.poNumber);
    await btn(page, 'Bring in its lines').click();
    await expect(page.getByText(`Against purchase order ${run.poNumber} from ${SUPPLIER.name}.`)).toBeVisible();
    await page.getByLabel('Accepted goods go to').selectOption({ label: PLACES.store.name });
    await expect(page.getByLabel('Rejected goods go to'), 'asked only at QC').toHaveCount(0);
    for (const [n, item] of ITEMS.entries()) await expect(lineSet(page, n + 1).getByLabel('Received')).toHaveValue(String(item.qty));
    await expectAccessible(page);
    await btn(page, 'Save the arrival').click();
    await expect(page).toHaveURL(/\/purchases\/receipts\/[0-9a-f-]{36}$/);
    run.receiptUrl = new URL(page.url()).pathname;
    await expect(page.getByRole('heading', { level: 1, name: 'Goods receipt waiting for QC' })).toBeVisible();
    await expect(fact(page, 'Supplier')).toHaveText(SUPPLIER.name);
    await expect(fact(page, 'Accepted goods go to')).toHaveText(PLACES.store.name);
    await expect(fact(page, 'Rejected goods go to')).toHaveText('None');
    await expectAccessible(page);
  });

});

test.describe('admin, checking what stores received (a second person, D-029)', () => {
  test.use({ storageState: stateFor('admin') });

  test('QC splits the first line, 8 accepted and 2 rejected with a reason, takes the second whole, and posts the receipt: nothing is in stock before that', async ({ page, request }) => {
    const onHand = async (itemId: string, locationId: string) =>
      (await api<{ position: string }>(request, `/stock/on-hand?input=${enc({ itemId, locationId, limit: 5 })}`)).position;
    expect(Number(await onHand(ITEMS[0]!.id, PLACES.store.id)), 'nothing in stock before QC').toBe(0);
    const places = (u: URL) => u.pathname === '/api/stock/locations';
    await page.route(places, (route) => route.abort('aborted'));
    await page.goto(run.receiptUrl);
    await page.getByRole('link', { name: 'Validate' }).click();
    await expect(page).toHaveURL(/\/qc$/);
    const l1 = page.getByRole('group', { name: /^Line 1: / });
    await l1.getByLabel('Accepted', { exact: true }).fill('8');
    await l1.getByLabel('Rejected', { exact: true }).fill('2');
    await l1.getByLabel('Why anything was rejected').fill('Cracked cases');
    // A dropped read of the places says so, and "Try again" keeps what was typed.
    await page.unroute(places);
    await btn(page, 'Try again').click();
    await expect(page.getByLabel('Rejected goods go to').getByRole('option', { name: PLACES.rejects.name })).toBeAttached();
    await expect(l1.getByLabel('Accepted', { exact: true })).toHaveValue('8');
    await expect(l1.getByLabel('Why anything was rejected')).toHaveValue('Cracked cases');
    // Something is rejected, so the place is asked, and refused in words at its box until it is said.
    await btn(page, 'Validate').click();
    const rejects = page.getByLabel('Rejected goods go to');
    await expect(rejects).toHaveAccessibleDescription(/Say where the rejected goods go\./);
    await rejects.selectOption({ label: PLACES.rejects.name });
    await expectAccessible(page);
    await btn(page, 'Validate').click();
    await expect(page).toHaveURL(new RegExp(`${run.receiptUrl}(\\?validated=.*)?$`));
    await expect(page.getByRole('heading', { level: 1, name: /^Goods receipt \S+/ })).toBeVisible();
    run.receiptNumber = (await page.getByRole('heading', { level: 1 }).innerText()).replace('Goods receipt ', '').trim();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Waiting for QC (done)', 'Posted (now)']);
    await expect(fact(page, 'Value at the order’s rates')).toBeVisible();
    await expectAccessible(page);
    // the goods moved: the accepted into the store, the rejects into the rejects place
    expect(Number(await onHand(ITEMS[0]!.id, PLACES.store.id))).toBe(8);
    expect(Number(await onHand(ITEMS[0]!.id, PLACES.rejects.id))).toBe(2);
    expect(Number(await onHand(ITEMS[1]!.id, PLACES.store.id))).toBe(4);
  });

  test('the order shows what came: everything on it has arrived, so its last receipt closes it', async ({ page }) => {
    await page.goto(run.poUrl);
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (done)', 'Placed (done)', 'Closed (now)']);
    await expectAccessible(page);
  });
});

// The supplier's bills, entered through the bill form. Attaching the supplier's own paper is the one step not done for real: the upload goes to a bucket
// (S3), and its check is the files specs' own (flow 9 uploads for real, to fake-bucket.ts). So the three calls of the attach (the presign, the post to the bucket and
// the confirm) are answered in the browser, with a fixture file row that is already "ready" (as the repo's own bill tests make it); the draft then
// goes through the form to the real API, which accepts the file by its id. Then the match view, posting within the tolerance, and a bill past it
// waiting for someone else's approval.
const bills = { first: '', second: '', third: '', firstNumber: '', thirdNumber: '' };

/** A purchase bill's file, ready (the supplier's own paper), made as the owner of the database. */
async function readyBillFile(): Promise<string> {
  const id = randomUUID();
  const su = new pg.Client({ connectionString: process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e' });
  await su.connect();
  try {
    await su.query('begin');
    await su.query("set local app.principal = 'system:e2e-seed'");
    await su.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
      values ($1, 'purchase_bill', $2, 'bill.pdf', 'application/pdf', 2048, 'ready')`, [id, `purchase_bill/${id}`]);
    await su.query('commit');
  } finally { await su.end(); }
  return id;
}

const BUCKET = `http://127.0.0.1:${process.env['E2E_S3_PORT'] ?? 8333}/radcore-files`;
/** Answers the three calls of attaching a supplier's bill in the browser, with a ready file row as the file the presign names. */
async function answerAttach(page: Page): Promise<void> {
  const id = await readyBillFile();
  // The file itself, for the bill's page to open (not intercepted: this request isn't the page's).
  expect((await page.request.put(`${BUCKET}/purchase_bill/${id}`, { headers: { 'content-type': 'application/pdf' }, data: '%PDF-1.4 e2e' })).ok()).toBe(true);
  await page.route('**/api/files/purchase-bill', (route) => (route.request().method() === 'POST'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, url: BUCKET, fields: { key: `purchase_bill/${id}` } }) })
    : route.continue()));
  await page.route(BUCKET, (route) => route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }));
  await page.route(`**/api/files/purchase-bill/${id}/confirm`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'checking' }) }));
}
/** Enters one bill through the form: for the item's PO line and the receipt that brought it, so many at the rate the supplier billed. Answers its page's path. */
async function enterBill(page: Page, bill: { n: number; item: number; qty: string; rate: string; total: string; noFile?: true }): Promise<string> {
  await answerAttach(page);
  await page.goto('/purchases/bills/new');
  await pick(page, /^Supplier/, SUPPLIER.name);
  await page.getByLabel('Supplier’s invoice number').fill(`INV-${u}-${bill.n}`);
  await page.getByLabel('Supplier’s invoice date').fill(today());
  await page.getByLabel('Supplier’s GSTIN').fill(GSTIN);
  await page.getByLabel('Total on the supplier’s bill').fill(bill.total);
  if (bill.noFile === undefined) {
    await page.getByLabel('Supplier’s bill', { exact: true }).setInputFiles({ name: 'bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
    await expect(page.getByText('Their bill is attached. Choose another file to replace it.')).toBeVisible();
  }
  await pick(page, /^Add the lines of a purchase order$/, run.poNumber);
  await btn(page, 'Add its lines').click();
  // the order has both items; this bill is for one of them
  await expect(page.getByRole('group', { name: /^Line 2: / })).toBeVisible();
  await btn(page, bill.item === 0 ? 'Remove line 2' : 'Remove line 1').click();
  const line = page.getByRole('group', { name: /^Line 1: / });
  await expect(line).toContainText(ITEMS[bill.item]!.name);
  await pick(page, /^Goods receipt$/, run.receiptNumber, line);
  await line.getByLabel('Quantity').fill(bill.qty);
  await line.getByLabel(/^Billed rate/).fill(bill.rate);
  await expectAccessible(page);
  await btn(page, 'Save the draft').click();
  await expect(page).toHaveURL(/\/purchases\/bills\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: `Draft bill for invoice INV-${u}-${bill.n}` })).toBeVisible();
  return new URL(page.url()).pathname;
}

test.describe('accounts, billing', () => {
  test.use({ storageState: stateFor('accounts') });

  test('enters a bill for each receipt line through the form, the first at the order’s rate and the second well above it', async ({ page }) => {
    // 8 chargers accepted at 500.00 = 4,000.00, GST 18%: 4,720.00. 4 batteries at 1,500.00 (the order says 1,000.00) = 6,000.00, GST: 7,080.00.
    bills.first = await enterBill(page, { n: 1, item: 0, qty: '8', rate: '500.00', total: '4720.00' });
    bills.second = await enterBill(page, { n: 2, item: 1, qty: '4', rate: '1500.00', total: '7080.00' });
    // the supplier billed the 2 rejected chargers as well, at 500.00 = 1,000.00, GST 18%: 1,180.00 (it is the rejects' return that this bill makes debitable)
    bills.third = await enterBill(page, { n: 3, item: 0, qty: '2', rate: '500.00', total: '1180.00' });
  });

  test('“Attach their bill” on a draft without one lands on the file box, and Confirm says it can’t post yet', async ({ page }) => {
    await enterBill(page, { n: 9, item: 0, qty: '1', rate: '500.00', total: '590.00', noFile: true });
    await btn(page, 'Confirm').click();
    await expect(dialog(page)).toContainText('can’t be posted yet');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('link', { name: 'Attach their bill' }).click();
    const box = page.getByLabel('Supplier’s bill', { exact: true });
    await expect(box).toBeFocused();
    await expect(box).toBeInViewport();
    await page.goBack();
    await inMore(page, 'Delete');
    await dialog(page).getByRole('button', { name: 'Delete' }).click();
    await expect(page).toHaveURL(/\/purchases\/bills$/);
  });

  test('a failed read is said and tried again, a receipt that can’t be read is never saved as not in yet, and Not in yet and Try again keep focus', async ({ page }) => {
    // Reads cut off as "aborted", which the fixture doesn't count as a problem.
    let ordersDown = true;
    await page.route(/\/api\/purchasing\/orders\?/, (route) => (ordersDown ? route.abort('aborted') : route.continue()));
    // A second receipt that can't be read: the real one listed again under another id.
    const other = randomUUID();
    await page.route(/\/api\/purchasing\/receipts\?/, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { items: { id: string; number: string }[] };
      await route.fulfill({ response: res, json: { ...body, items: body.items.flatMap((r) => [r, { ...r, id: other, number: `${r.number}-X` }]) } });
    });
    await page.route(`**/api/purchasing/receipts/${other}`, (route) => route.abort('aborted'));
    await page.goto('/purchases/bills/new');
    await pick(page, /^Supplier/, SUPPLIER.name);
    await page.getByLabel('Supplier’s invoice number').fill(`INV-${u}-0`);
    await page.getByLabel('Supplier’s invoice date').fill(today());
    await page.getByLabel('Total on the supplier’s bill').fill('1.00');
    await expect(page.getByText('This supplier’s purchase orders could not be read.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('This supplier has no purchase order to bill')).toHaveCount(0);
    ordersDown = false;
    await btn(page, 'Try again').click();
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await pick(page, /^Add the lines of a purchase order$/, run.poNumber);
    await btn(page, 'Add its lines').click();
    await btn(page, 'Remove line 2').click();
    const line = page.getByRole('group', { name: /^Line 1: / });
    await line.getByLabel('Quantity').fill('1');
    const box = line.getByRole('combobox', { name: 'Goods receipt' });
    await pick(page, /^Goods receipt$/, run.receiptNumber, line);
    await btn(page, 'Not in yet').click();
    await expect(box).toBeFocused();
    await pick(page, /^Goods receipt$/, run.receiptNumber, line);
    await expect(line).toContainText('accepted on it');
    await box.click();
    await box.fill(run.receiptNumber);
    await page.getByRole('option', { name: /-X, / }).click();
    await expect(line.getByText('That receipt could not be read.')).toBeVisible({ timeout: 15_000 });
    // Trying again keeps the keyboard on this line's receipt box (RAD-269).
    await line.getByRole('button', { name: 'Try again' }).click();
    await expect(box).toBeFocused();
    await expect(line.getByText('That receipt could not be read.')).toBeVisible({ timeout: 15_000 });
    await btn(page, 'Save the draft').click();
    await expect(line.getByText(/^That receipt’s line for these goods isn’t known/)).toBeVisible();
    await expect(page).toHaveURL(/\/purchases\/bills\/new$/);
    // "Not in yet" is what the refusal asks for, so the refusal goes with it.
    await btn(page, 'Not in yet').click();
    await expect(line.getByText(/^That receipt’s line for these goods isn’t known/)).toHaveCount(0);
    await expect(box).toBeFocused();
  });

  test('the first bill’s page shows the three-way match, within tolerance; Post it posts it at once and it draws its number', async ({ page }) => {
    await page.goto(bills.first);
    await expect(page.getByRole('heading', { level: 1, name: `Draft bill for invoice INV-${u}-1` })).toBeVisible();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (now)', 'Posted']);
    await expect(fact(page, 'Supplier')).toHaveText(SUPPLIER.name);
    const download = page.waitForEvent('download');
    await fact(page, 'Supplier’s bill').getByRole('button', { name: 'Download their bill' }).click();
    expect((await download).suggestedFilename()).toBe('bill.pdf');
    const match = page.getByRole('region', { name: 'Goods against their purchase orders and receipts' }).getByRole('row').nth(1);
    await expect(match).toContainText(ITEMS[0]!.name);
    await expect(match).toContainText(run.poNumber);
    await expect(match).toContainText('Received');
    await expect(match).toContainText('Within tolerance');
    await expect(page.getByText('₹4,720.00').first()).toBeVisible(); // the supplier's total, and the one worked out
    await expectAccessible(page);
    await expect(page.getByRole('link', { name: `Purchase order ${run.poNumber}` })).toBeVisible();
    await expect(page.getByRole('link', { name: `Goods receipt ${run.receiptNumber}` })).toBeVisible();
    await btn(page, 'Confirm').click();
    await expect(dialog(page)).toContainText('It’s within the tolerance, so it posts now');
    await dialog(page).getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: /^Purchase bill \S+/ })).toBeVisible();
    bills.firstNumber = (await page.getByRole('heading', { level: 1 }).innerText()).replace('Purchase bill ', '').trim();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (done)', 'Posted (now)']);
    await expect(fact(page, 'CGST')).toHaveText('₹360.00');
    await expect(fact(page, 'SGST')).toHaveText('₹360.00');
    await expect(fact(page, 'Total').last()).toHaveText('₹4,720.00');
    await expectAccessible(page);
  });

  test('the second bill is past the tolerance: the match says so, and Post it asks for approval instead of posting', async ({ page }) => {
    await page.goto(bills.second);
    const match = page.getByRole('region', { name: 'Goods against their purchase orders and receipts' }).getByRole('row').nth(1);
    await expect(match).toContainText(ITEMS[1]!.name);
    await expect(match).toContainText('Past tolerance');
    await expect(match).toContainText('50%');
    await btn(page, 'Confirm').click();
    await expect(dialog(page)).toContainText('It’s past the tolerance, so it waits');
    await dialog(page).getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(status(page, 'Past the tolerance, so it’s waiting for someone else’s approval').first()).toBeAttached();
    await expect(page.getByText('This bill is waiting for someone else’s approval')).toBeVisible();
    await expect(btn(page, 'Confirm')).toHaveCount(0);
    await expectAccessible(page);
  });
});

test.describe('admin, approving the bill', () => {
  test.use({ storageState: stateFor('admin') });

  test('the approvals screen names the line past the tolerance and the totals; approving posts the bill', async ({ page }) => {
    await page.goto('/purchases/bills/approvals');
    await expect(page.getByRole('heading', { level: 1, name: 'Purchase bill approvals' })).toBeVisible();
    // Picked by the link to its bill: another spec's bill may be waiting too.
    await page.getByRole('row').filter({ has: page.locator(`a[href="${bills.second}"]`) }).getByRole('button', { name: /^Review the bill/ }).click();
    await expect(page.getByText(`INV-${u}-2`).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(`${ITEMS[1]!.name} on ${run.poNumber}: 50% above its PO rate`)).toBeVisible();
    await expect(page.getByText('₹7,080.00').first()).toBeVisible();
    await expectAccessible(page);
    await btn(page, 'Approve and post').first().click();
    await dialog(page).getByRole('button', { name: 'Approve and post' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(status(page, 'Approved and posted').first()).toBeAttached();
  });
});

test.describe('accounts, after billing', () => {
  test.use({ storageState: stateFor('accounts') });

  test('the second bill is posted and the Purchase bills list shows both, newest first', async ({ page }) => {
    await page.goto(bills.second);
    await expect(page.getByRole('heading', { level: 1, name: /^Purchase bill \S+/ })).toBeVisible();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (done)', 'Posted (now)']);
    await expect(fact(page, 'Total').last()).toHaveText('₹7,080.00');
    await page.goto('/purchases/bills');
    await expect(page.getByRole('heading', { level: 1, name: 'Purchase bills' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: `INV-${u}-1` })).toContainText(bills.firstNumber);
    await expect(page.getByRole('row').filter({ hasText: `INV-${u}-2` })).toBeVisible();
    // The list is searched by the supplier's own bill number too, and its box says so.
    await page.getByRole('searchbox', { name: 'Search by number, party or supplier’s bill number' }).fill(`INV-${u}-2`);
    await btn(page, 'Show').click();
    await expect(page.getByRole('row').filter({ hasText: `INV-${u}-1` })).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: `INV-${u}-2` })).toBeVisible();
    await expectAccessible(page);
  });

  test('the third bill, for the 2 rejects, is within tolerance and posts at once', async ({ page }) => {
    await page.goto(bills.third);
    await expect(page.getByRole('heading', { level: 1, name: `Draft bill for invoice INV-${u}-3` })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Goods against their purchase orders and receipts' }).getByRole('row').nth(1)).toContainText('Within tolerance');
    await btn(page, 'Confirm').click();
    await dialog(page).getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: /^Purchase bill \S+/ })).toBeVisible();
    bills.thirdNumber = (await page.getByRole('heading', { level: 1 }).innerText()).replace('Purchase bill ', '').trim();
    await expect(fact(page, 'Total').last()).toHaveText('₹1,180.00');
    await expectAccessible(page);
  });
});

// The rejects go back. They are in the rejects place, and the supplier has billed them (the third bill), so the return is settled on a debit note
// for what was billed, applied to that bill, and what leaves the rejects place is the 2 chargers.
const back = { url: '', number: '', debitNumber: '' };

test.describe('accounts, sending the rejects back', () => {
  test.use({ storageState: stateFor('accounts') });

  test('drafts a return of the 2 cracked chargers from the receipt: the screen shows them as billed, and the debit note before it is numbered', async ({ page, request }) => {
    const onHand = async (itemId: string, locationId: string) =>
      Number((await api<{ position: string }>(request, `/stock/on-hand?input=${enc({ itemId, locationId, limit: 5 })}`)).position);
    expect(await onHand(ITEMS[0]!.id, PLACES.rejects.id), 'the rejects are in the rejects place').toBe(2);
    await page.goto('/purchases/returns/new');
    await pick(page, /^Supplier/, SUPPLIER.name);
    await page.getByLabel('Rejects place', { exact: true }).selectOption({ label: PLACES.rejects.name });
    await page.getByLabel('Why they go back').fill('Cracked cases');
    await pick(page, /^Add rejects from a goods receipt$/, run.receiptNumber);
    await expect(page.getByText(`${ITEMS[0]!.name} (${ITEMS[0]!.sku}): 2 rejected`)).toBeVisible();
    await btn(page, 'Send these back').click();
    await expect(page.getByRole('group', { name: /^Line 1: / })).toBeVisible();
    await expectAccessible(page);
    await btn(page, 'Save the draft').click();
    await expect(page).toHaveURL(/\/purchases\/returns\/[0-9a-f-]{36}$/);
    back.url = new URL(page.url()).pathname;
    await expect(page.getByRole('heading', { level: 1, name: 'Draft supplier return' })).toBeVisible();
    await expect(fact(page, 'Supplier')).toHaveText(SUPPLIER.name);
    await expect(fact(page, 'Rejects place')).toHaveText(PLACES.rejects.name);
    await expect(fact(page, 'Why they go back')).toHaveText('Cracked cases');
    // all 2 were billed (the third bill), at its rate: 2 x 500.00 = 1,000.00 + GST 90.00 + 90.00; nothing is back against goods not yet billed
    const row = page.getByRole('row').filter({ hasText: ITEMS[0]!.sku });
    await expect(row).toContainText(run.receiptNumber);
    await expect(row).toContainText(bills.thirdNumber);
    await expect(row).toContainText('₹1,000.00');
    await expect(fact(page, 'Back against goods not yet billed')).toHaveText('₹0.00');
    const note = page.locator('dl[aria-label="Debit note"]');
    await expect(note.locator('dt', { hasText: /^Number$/ }).locator('xpath=following-sibling::dd[1]')).toHaveText('Numbered when the return posts');
    await expect(note.locator('dt', { hasText: /^CGST$/ }).locator('xpath=following-sibling::dd[1]')).toHaveText('₹90.00');
    await expect(note.locator('dt', { hasText: /^SGST$/ }).locator('xpath=following-sibling::dd[1]')).toHaveText('₹90.00');
    await expect(note.locator('dt', { hasText: /^Total$/ }).locator('xpath=following-sibling::dd[1]')).toHaveText('₹1,180.00');
    await expectAccessible(page);
    expect(await onHand(ITEMS[0]!.id, PLACES.rejects.id), 'a draft moves nothing').toBe(2);
  });

  test('posting it takes the 2 out of the rejects place, numbers the return and its debit note, and applies the note to the bill', async ({ page, request }) => {
    await page.goto(back.url);
    await btn(page, 'Post it').click();
    await dialog(page).getByRole('button', { name: 'Post it' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(status(page, /^Return \S+ posted, with debit note \S+/).first()).toBeAttached();
    await expect(page.getByRole('heading', { level: 1, name: /^Supplier return \S+/ })).toBeVisible();
    back.number = (await page.getByRole('heading', { level: 1 }).innerText()).replace('Supplier return ', '').trim();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (done)', 'Posted (now)']);
    const note = page.locator('dl[aria-label="Debit note"]');
    back.debitNumber = (await note.locator('dt', { hasText: /^Number$/ }).locator('xpath=following-sibling::dd[1]').innerText()).trim();
    expect(back.debitNumber).not.toBe('Numbered when the return posts');
    await expect(page.getByText(new RegExp(`^${bills.thirdNumber}: ₹1,180\\.00, on `))).toBeVisible();
    await expectAccessible(page);
    const rejects = Number((await api<{ position: string }>(request, `/stock/on-hand?input=${enc({ itemId: ITEMS[0]!.id, locationId: PLACES.rejects.id, limit: 5 })}`)).position);
    expect(rejects, 'the cracked chargers have left').toBe(0);
  });

  test('the returns list shows the posted return', async ({ page }) => {
    await page.goto('/purchases/returns');
    await expect(page.getByRole('heading', { level: 1, name: 'Supplier returns' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: back.number })).toBeVisible({ timeout: 15_000 });
    await expectAccessible(page);
  });
});

// The payment, by the Owner: anyone else's past 10,000.00 in a day waits (D-050). What the supplier is owed after the debit note: the first bill 4,720.00 and the second 7,080.00 (the third, 1,180.00, is cleared by the
// debit note's 1,180.00), 11,800.00 in all. It is recorded through the Record a payment screen (a payment to a supplier), which offers to apply it to the
// supplier's open bills at once; the first bill is paid there, and the second from the payment's own page (Apply to bills), where the first no longer shows.
const paid = { number: '', url: '' };

test.describe('owner, paying the supplier', () => {
  test.use({ storageState: stateFor('owner') });

  test('records a payment of 11,800.00 to the supplier from the bank, through the screen', async ({ page }) => {
    await page.goto('/accounts/payments/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Record a payment' })).toBeVisible();
    await page.getByLabel('A payment: money paid to a supplier').check();
    await pick(page, /^Supplier/, SUPPLIER.name);
    await page.getByLabel('Amount', { exact: true }).fill('11800');
    const bank = (await page.getByLabel('Money account').locator('option', { hasText: /bank/i }).first().textContent())!;
    await page.getByLabel('Money account').selectOption({ label: bank });
    await page.getByLabel(/^Reference/).fill(`UTR-${u}-PAY`);
    await expectAccessible(page);
    await btn(page, 'Record it').click();
    await expect(page.getByRole('heading', { level: 2, name: /^Payment \S+/ })).toBeVisible();
    paid.number = (await page.getByRole('heading', { level: 2 }).first().innerText()).replace('Payment ', '').trim();
    await expect(page.locator('#main').getByText(`Payment ${paid.number} recorded.`)).toBeVisible();
    await expect(page.locator('#main').getByText('₹11,800.00', { exact: true })).toBeVisible();
    // the supplier's two open bills are offered (the third is cleared by the debit note); the first is paid now and the second later
    const apply = page.locator('section[aria-labelledby="payment-apply"]');
    await expect(apply.getByLabel(new RegExp('^Apply to ')).filter({ visible: true })).toHaveCount(2);
    await apply.getByLabel(new RegExp(`^Apply to .*INV-${u}-1`)).fill('4720');
    await expectAccessible(page);
    await btn(page, 'Apply it').click();
    await expect(status(page, 'Applied to 1 bill(s).').first()).toBeAttached();
  });

  test('the payment’s page shows 4,720.00 applied; Apply to bills pays the second bill’s 7,080.00 from there, nothing left', async ({ page }) => {
    await page.goto('/accounts/payments');
    await page.getByRole('link', { name: paid.number }).click();
    await expect(page).toHaveURL(/\/accounts\/payments\/[0-9a-f-]{36}$/);
    paid.url = new URL(page.url()).pathname;
    await expect(page.getByRole('heading', { level: 1, name: `Payment ${paid.number}` })).toBeVisible();
    await expect(fact(page, 'Party')).toHaveText(SUPPLIER.name);
    const cell = (label: string) => page.locator('dl[aria-label="In numbers"]').locator('div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).locator('dd');
    await expect(cell('Amount')).toHaveText('₹11,800.00');
    await expect(cell('Applied to bills')).toHaveText('₹4,720.00');
    await expect(cell('Left')).toHaveText('₹7,080.00');
    await expectAccessible(page);
    await btn(page, 'Apply to bills').click();
    // the first bill is paid, so only the second is offered
    await expect(dialog(page).getByLabel(new RegExp('^Apply to ')).filter({ visible: true })).toHaveCount(1);
    await dialog(page).getByLabel(new RegExp(`^Apply to .*INV-${u}-2`)).fill('7080');
    await expectAccessible(page);
    await dialog(page).getByRole('button', { name: 'Apply it' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(cell('Applied to bills')).toHaveText('₹11,800.00');
    await expect(cell('Left')).toHaveText('₹0.00');
    await expect(page.getByRole('row').filter({ hasText: '₹4,720.00' })).toHaveCount(1);
    await expect(page.getByRole('row').filter({ hasText: '₹7,080.00' })).toHaveCount(1);
    await expect(btn(page, 'Apply to bills')).toHaveCount(0);
    await expectAccessible(page);
  });
});

test.describe('accounts, taking the return back', () => {
  test.use({ storageState: stateFor('accounts') });

  test('cancelling the return with a reason puts the 2 back in the rejects place and reverses the debit note', async ({ page, request }) => {
    await page.goto(back.url);
    await btn(page, 'Cancel it').click();
    await dialog(page).getByLabel('Reason').fill('Supplier will collect them instead');
    await expectAccessible(page);
    await dialog(page).getByRole('button', { name: 'Cancel it' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(status(page, 'Return cancelled').first()).toBeAttached();
    await expect(bar(page).getByRole('listitem')).toHaveText(['Draft (done)', 'Posted (done)', 'Cancelled (now)']);
    await expect(page.getByText(new RegExp(`^${bills.thirdNumber}: ₹1,180\\.00, on .*, reversed$`))).toBeVisible();
    const rejects = Number((await api<{ position: string }>(request, `/stock/on-hand?input=${enc({ itemId: ITEMS[0]!.id, locationId: PLACES.rejects.id, limit: 5 })}`)).position);
    expect(rejects, 'the rejects are back').toBe(2);
    await expectAccessible(page);
  });
});

test.describe('owner, paying a bill from its page', () => {
  test.use({ storageState: stateFor('owner') });

  test('the bill the return put back to owing reads Not paid; Register payment on it pays it (RAD-223)', async ({ page, pageProblems }) => {
    await page.goto(bills.third);
    await expect(page.getByText('Not paid', { exact: true })).toBeVisible();
    await btn(page, 'Register payment').click();
    // The press reads the balance first (RAD-265): the reads are cut only once the box is open.
    await expect(dialog(page)).toBeVisible();
    // A failed refresh under the open dialog: Escape and Try again leave focus on the heading, as on an invoice.
    const gone = new RegExp(`/api/purchasing/bills/${bills.third.split('/').pop()}($|\\?)`);
    await page.route(gone, (route) => route.abort());
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    const notice = page.locator('#main').getByText('These figures couldn’t be refreshed and may be out of date.');
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('#main h1')).toBeFocused();
    await page.unroute(gone);
    pageProblems.splice(0);
    await btn(page, 'Try again').click();
    await expect(notice).toHaveCount(0);
    await expect(page.locator('#main h1')).toBeFocused();
    await btn(page, 'Register payment').click();
    await expect(dialog(page).getByLabel('Amount', { exact: true })).toHaveValue('1180.00');
    const account = dialog(page).getByLabel('Money account');
    await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! });
    await expectAccessible(page);
    await dialog(page).getByRole('button', { name: 'Register payment' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('#main h1')).toBeFocused();
    await expect(page.getByText('Paid', { exact: true })).toBeVisible();
    await expect(btn(page, 'Register payment')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Journal entries' })).toBeVisible();
    await page.goto('/purchases/bills');
    await page.getByRole('combobox', { name: 'Payment', exact: true }).selectOption({ label: 'Paid' });
    await expect(page.getByRole('row').filter({ hasText: `INV-${u}-3` })).toContainText('Paid');
  });
});
