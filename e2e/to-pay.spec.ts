// To pay (RAD-274): from the dashboard to a supplier's open bills, one paid in full and one in part from there, and a
// payment recorded on its own applied to an expense. A Vyapar opening bill isn't made here: any opening document in the
// suite's shared books marks step 5 of the move from Vyapar as done (tools/to-pay.test.ts applies to one instead).
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, showTheme, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedReadyFile, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const SUPPLIER = `To pay supplier ${u}`;
const today = indiaDate(new Date());
// A day older, so it is due first and the dialog starts on it.
const yesterday = indiaDate(new Date(Date.now() - 86_400_000));
const [first, second] = [`INV1-${u}`, `INV2-${u}`];
let supplierId = '';
/** A posted expense on credit, under a category of this file's own. */
let owe: (supplier: string, number: string, date: string, amount: string) => Promise<void>;
let setup: APIRequestContext;

async function api<T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await request.get(`/api${path}`) : await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));

test.beforeAll(async ({ baseURL }) => {
  setup = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E To pay setup ${u}` })).email);
  const r = setup;
  supplierId = (await api<{ id: string }>(r, 'post', '/parties', { name: SUPPLIER, kinds: ['supplier'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  await openYearFor(yesterday);
  await openYearFor(today);
  const chart = await api<{ items: { id: string; type: string; controlKind: string }[] }>(r, 'get', `/accounts?input=${enc({})}`);
  const { id: accountId } = await api<{ id: string }>(r, 'post', '/accounts',
    { name: `To pay cost ${u}`, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id });
  const { id: categoryId } = await api<{ id: string }>(r, 'post', '/expense-categories',
    { name: `To pay category ${u}`, credit: 'blocked', blockedClause: '(b)(i)', accountIds: [accountId] });
  owe = async (supplier, number, date, amount) => {
    const { id } = await api<{ id: string }>(r, 'post', '/expenses', { businessDate: date, supplierId: supplier, supplierInvoiceNumber: number,
      supplierInvoiceDate: date, supplierGstin: null, payFromAccountId: null, statedTotal: amount, fileId: await seedReadyFile('expense_bill'),
      notes: null, lines: [{ categoryId, accountId, description: null, taxable: amount, gstRate: '0', cgst: '0', sgst: '0', igst: '0' }] });
    await api(r, 'post', `/expenses/${id}/post`, { id });
  };
  await owe(supplierId, first, yesterday, '50');
  await owe(supplierId, second, today, '100');
});
test.afterAll(async () => { await setup?.dispose(); });

const main = (page: Page) => page.locator('#main');
const card = (page: Page, term: string) => main(page).locator(`dt:text-is("${term}") + dd`).first();
// The bills table only: a credit applied to a bill names it again in the table of applications.
const bill = (page: Page, number: string) => main(page).locator('table.to-pay-bills').getByRole('row').filter({ hasText: number });

test('pay a supplier from To pay, then apply a recorded payment to an expense', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard');
  await main(page).locator('.dash-kpi', { hasText: 'To pay' }).getByRole('link').click();
  await expect(page).toHaveURL(/\/accounts\/to-pay$/);
  await expect(main(page).getByRole('row').filter({ hasText: SUPPLIER })).toContainText('₹150.00');
  await expectAccessible(page);
  // A group's heading is its row's only th, and it shows (RAD-274).
  const group = page.getByLabel('Group by');
  await group.selectOption({ label: 'Oldest due' });
  await expect(main(page).locator('tbody th').filter({ hasText: formatDate(yesterday) })).toBeVisible();
  await group.selectOption({ label: 'Nothing' });

  await main(page).getByRole('link', { name: SUPPLIER }).click();
  await expect(card(page, 'Owed')).toHaveText('₹150.00');
  await expect(bill(page, second)).toContainText('₹100.00');
  await page.getByRole('button', { name: 'Register payment', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Register payment' });
  // The page isn't about one bill: a box for each, the one due first filled in, and no total to type.
  await expect(dialog.getByLabel(new RegExp(`^Pay ${first}`))).toHaveValue('50.00');
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'e2e/pictures/to-pay-register-payment.png' });
  await dialog.getByLabel(new RegExp(`^Pay ${second}`)).fill('30.00');
  await expect(dialog).toContainText('Payment: ₹80.00');
  const account = dialog.getByLabel('Money account');
  await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! });
  await dialog.getByRole('button', { name: 'Register payment' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card(page, 'Owed')).toHaveText('₹70.00');
  await expect(bill(page, first)).toHaveCount(0);
  await expect(bill(page, second)).toContainText('₹70.00');

  await page.goto('/accounts/payments/new');
  await page.getByRole('radio', { name: /^A payment/ }).check();
  const box = page.getByRole('combobox', { name: 'Supplier' });
  const option = page.getByRole('option', { name: new RegExp(`^${SUPPLIER}`) }).first();
  await expect(async () => {
    await box.fill('');
    await box.fill(SUPPLIER);
    await expect(option).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await option.click();
  await page.getByLabel('Amount', { exact: true }).fill('30.00');
  const from = page.getByLabel('Money account');
  await from.selectOption({ label: (await from.locator('option', { hasText: /bank/i }).first().textContent())! });
  await page.getByRole('button', { name: 'Record it' }).click();
  await page.getByLabel(new RegExp(`^Apply to ${second}`)).fill('10.00');
  await page.getByRole('button', { name: 'Apply it' }).click();
  await expect(main(page).getByText('Applied to 1 bill(s).')).toBeVisible();

  // Opened again after a save, the form offers what's open now, not the copy it read the first time.
  const number = (await page.getByRole('heading', { level: 2, name: /^Payment \S+/ }).innerText()).replace('Payment ', '').trim();
  await page.goto('/accounts/payments');
  await page.getByRole('link', { name: number }).click();
  const apply = page.getByRole('button', { name: 'Apply to bills' });
  const form = page.getByRole('dialog');
  const box2 = (open: string) => form.getByLabel(new RegExp(`^Apply to ${second} .*${open}`));
  await apply.click();
  await box2('60\\.00').fill('5.00');
  await form.getByRole('button', { name: 'Apply it' }).click();
  await expect(form).toHaveCount(0);
  await apply.click();
  await expect(box2('55\\.00')).toBeVisible();

  await page.goto(`/accounts/to-pay/${supplierId}`);
  // Owed is what's open on the bills: the ₹15.00 still unapplied is shown beside it, never taken off (D-048).
  await expect(card(page, 'Owed')).toHaveText('₹55.00');
  await expect(card(page, 'Advances with suppliers')).toHaveText('₹15.00');
  await expect(bill(page, second)).toContainText('₹55.00');
  // At a desk and on the narrowest phone, with a picture of each for the reviewers (e2e.yml keeps e2e/pictures).
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [name, path] of [['list', '/accounts/to-pay'], ['supplier', `/accounts/to-pay/${supplierId}`]] as const) {
      await page.goto(path);
      await expect(card(page, 'Owed')).toBeVisible();
      await expect(main(page).getByRole('row').filter({ hasText: name === 'list' ? SUPPLIER : second })).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await expectAccessible(page);
      await page.screenshot({ path: `e2e/pictures/to-pay-${name}-${width}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1366, height: 800 });
  await showTheme(page, 'dark');
  await expectAccessible(page);
  await page.screenshot({ path: 'e2e/pictures/to-pay-supplier-1366-dark.png', fullPage: true });
});

// RAD-275: a billed reject goes back on a bill already paid, so the whole debit note is credit not used.
test.describe('a return’s credit', () => {
  test.use({ expectedStatuses: [422] }); // the cancel that is refused
  test('applies a return’s unused credit to another bill, and undoes it', async ({ page, browser, baseURL }) => {
    test.setTimeout(120_000);
    const r = setup;
    const n = randomUUID().slice(0, 6).toUpperCase();
    const first14 = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}A1Z`;
    const gstin = `${first14}${gstinCheckChar(first14)}`;
    const party = (await api<{ id: string }>(r, 'post', '/parties', { name: `To pay credit ${n}`, kinds: ['supplier'], gstin, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
    await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
    const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `To pay goods ${n}` });
    const { id: itemId } = await api<{ id: string }>(r, 'post', '/items', { sku: `TP-${n}`, name: `To pay part ${n}`, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' });
    const place = async (code: string, kind: string) => (await api<{ id: string }>(r, 'post', '/stock/locations', { code: `${code}-${n}`, name: `${code} ${n}`, kind })).id;
    const [locationId, rejectsLocationId] = [await place('TPS', 'store'), await place('TPR', 'rejected')];
    const order = await api<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: party, businessDate: today, expectedBy: null, notes: null,
      lines: [{ itemId, qty: '2.000', rate: '1000.00' }] });
    const asked = await api<{ approvalId: string | null; versionHash: string | null }>(r, 'post', `/purchasing/orders/${order.id}/place`, {});
    if (asked.approvalId !== null) {
      const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
      await api(owner.request, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash });
      await owner.close();
    }
    const poLineId = (await api<{ lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${order.id}`)).lines[0]!.id;
    const receipt = await api<{ id: string }>(r, 'post', '/purchasing/receipts', { orderId: order.id, businessDate: today, locationId, rejectsLocationId,
      supplierRef: null, notes: null, lines: [{ orderLineId: poLineId, received: '2.000' }] });
    const receiptLineId = (await api<{ lines: { id: string }[] }>(r, 'get', `/purchasing/receipts/${receipt.id}`)).lines[0]!.id;
    // A second person checks the goods (D-029).
    const checker = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
    await api(checker.request, 'post', `/purchasing/receipts/${receipt.id}/post`, { lines: [{ lineId: receiptLineId, batches: [{ batchNo: null, accepted: '1.000', rejected: '1.000' }],
      rejectReason: 'Dented', serials: [] }] });
    await checker.close();
    const batchId = (await api<{ lines: { batches: { batchId: string }[] }[] }>(r, 'get', `/purchasing/receipts/${receipt.id}`)).lines[0]!.batches[0]!.batchId;
    const theirs = async (number: string, lines: unknown[], statedTotal: string) => {
      const { id } = await api<{ id: string }>(r, 'post', '/purchasing/bills', { supplierId: party, businessDate: today, supplierInvoiceNumber: number,
        supplierInvoiceDate: today, supplierGstin: gstin, statedTotal, fileId: await seedReadyFile('purchase_bill'), notes: null, lines });
      await api(r, 'post', `/purchasing/bills/${id}/post`, {});
      return id;
    };
    const line = { kind: 'goods', poLineId, receiptLineId, qty: '1.000', rate: '1000.00' };
    // The later bill holds the reject, so the return debits it; the other stays open for the credit.
    await theirs(`OPEN-${n}`, [line], '1050.00');
    const paidBill = await theirs(`PAID-${n}`, [line], '1050.00');
    const chart = await api<{ items: { id: string; name: string; systemKey: string | null }[] }>(r, 'get', `/accounts?input=${enc({})}`);
    const paid = await api<{ id: string }>(r, 'post', '/payments', { kind: 'payment', partyId: party, businessDate: today, amount: '1050.00',
      accountId: chart.items.find((a) => a.systemKey === 'bank')!.id });
    await api(r, 'post', `/payments/${paid.id}/allocations`, { id: paid.id, businessDate: today,
      lines: [{ documentTable: 'purchase_bills', documentId: paidBill, amount: '1050.00' }] });
    const back = await api<{ id: string }>(r, 'post', '/purchasing/returns', { supplierId: party, businessDate: today, locationId: rejectsLocationId,
      reason: 'Dented', notes: null, lines: [{ receiptLineId, qty: '1.000', batches: [{ batchId, qty: '1.000' }], serials: [] }] });
    await api(r, 'post', `/purchasing/returns/${back.id}/post`, { id: back.id });

    await page.goto(`/accounts/to-pay/${party}`);
    const unused = main(page).getByRole('region', { name: 'Credits not used' }).getByRole('row').filter({ hasText: 'Return' });
    await expect(unused).toContainText('₹1,050.00');
    await unused.getByRole('button', { name: /^Apply / }).click();
    const dialog = page.getByRole('dialog', { name: /^Apply / });
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1050.00');
    await dialog.getByLabel('Amount', { exact: true }).fill('200.00');
    await dialog.getByRole('button', { name: 'Apply it' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(bill(page, `OPEN-${n}`)).toContainText('₹850.00');
    await expect(unused).toContainText('₹850.00');
    await expectAccessible(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'e2e/pictures/to-pay-credits-320.png', fullPage: true });
    await page.setViewportSize({ width: 1366, height: 800 });
    await page.screenshot({ path: 'e2e/pictures/to-pay-credits-1366.png', fullPage: true });

    // While some is on another bill, the return can't be cancelled, and its page says where to undo that.
    await page.goto(`/purchases/returns/${back.id}`);
    await page.getByRole('button', { name: 'Cancel it' }).click();
    const cancel = page.getByRole('dialog', { name: 'Cancel this return?' });
    await cancel.getByLabel('Reason').fill('Raised in error');
    await cancel.getByRole('button', { name: 'Cancel it' }).click();
    await expect(cancel.getByRole('alert').filter({ hasText: 'on the supplier’s To pay page' })).toBeVisible();
    await page.goto(`/accounts/to-pay/${party}`);

    await main(page).getByRole('button', { name: `Undo ₹200.00 applied to OPEN-${n}` }).click();
    const undo = page.getByRole('dialog', { name: 'Reverse this application' });
    await undo.getByLabel('Reason').fill('Applied in error');
    await undo.getByRole('button', { name: 'Reverse the application' }).click();
    await expect(undo).toHaveCount(0);
    await expect(page.locator('#main h1')).toBeFocused();
    await expect(bill(page, `OPEN-${n}`)).toContainText('₹1,050.00');
    await expect(unused).toContainText('₹1,050.00');
  });
});

// Paid from another tab while the dialog was open: it stays and says so (found by e2e on #871).
test('Register payment says nothing is left when the only bill was paid meanwhile', async ({ page }) => {
  const party = (await api<{ id: string }>(setup, 'post', '/parties', { name: `To pay settled ${u}`, kinds: ['supplier'], gstin: null, pan: null,
    composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  await owe(party, `ONLY-${u}`, today, '40');
  await page.goto(`/accounts/to-pay/${party}`);
  await page.getByRole('button', { name: 'Register payment', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Register payment' });
  const account = dialog.getByLabel('Money account');
  await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! });

  const chart = await api<{ items: { id: string; systemKey: string | null }[] }>(setup, 'get', `/accounts?input=${enc({})}`);
  const paid = await api<{ id: string }>(setup, 'post', '/payments', { kind: 'payment', partyId: party, businessDate: today, amount: '40.00',
    accountId: chart.items.find((a) => a.systemKey === 'bank')!.id });
  const owed = await api<{ bills: { table: string; id: string }[] }>(setup, 'get', `/to-pay/${party}?input=${enc({ id: party })}`);
  await api(setup, 'post', `/payments/${paid.id}/allocations`, { id: paid.id, businessDate: today,
    lines: [{ documentTable: owed.bills[0]!.table, documentId: owed.bills[0]!.id, amount: '40.00' }] });

  await dialog.getByRole('button', { name: 'Register payment' }).click();
  await expect(dialog).toContainText('There’s nothing left to pay here');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await dialog.locator('.kit-button', { hasText: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  const recorded = await api<{ items: unknown[] }>(setup, 'get', `/payments?input=${enc({ filter: { partyId: party }, limit: 10 })}`);
  expect(recorded.items).toHaveLength(1);
});

// Two presses at one instant both record; the second isn't applied (e2e on #871). The other tab's money lands between this
// one's record and its apply.
test.describe('a payment that could not be applied', () => {
  test.use({ expectedStatuses: [422] }); // the refusal these two are about
  for (const [theirs, twice] of [['40.00', true], ['25.00', false]] as const) {
    test(`${twice ? 'says it may be twice' : 'does not say twice'} and is still named after a reload`, async ({ page }) => {
      const n = randomUUID().slice(0, 6).toUpperCase();
      const party = (await api<{ id: string }>(setup, 'post', '/parties', { name: `To pay twice ${n}`, kinds: ['supplier'], gstin: null, pan: null,
        composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
      await owe(party, `TWICE-${n}`, today, '40');
      const chart = await api<{ items: { id: string; systemKey: string | null }[] }>(setup, 'get', `/accounts?input=${enc({})}`);
      const bank = chart.items.find((a) => a.systemKey === 'bank')!.id;
      await page.goto(`/accounts/to-pay/${party}`);
      await page.getByRole('button', { name: 'Register payment', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Register payment' });
      const account = dialog.getByLabel('Money account');
      await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! });
      await page.route('**/api/payments/*/allocations', async (route) => {
        const other = await api<{ id: string }>(setup, 'post', '/payments', { kind: 'payment', partyId: party, businessDate: today, amount: theirs, accountId: bank });
        const owed = await api<{ bills: { table: string; id: string }[] }>(setup, 'get', `/to-pay/${party}?input=${enc({ id: party })}`);
        await api(setup, 'post', `/payments/${other.id}/allocations`, { id: other.id, businessDate: today,
          lines: [{ documentTable: owed.bills[0]!.table, documentId: owed.bills[0]!.id, amount: theirs }] });
        await route.continue();
      });
      await dialog.getByRole('button', { name: 'Register payment' }).click();
      const alert = main(page).getByRole('alert').filter({ hasText: 'none of it was applied' });
      await expect(alert).toBeVisible();
      await expect(alert.getByText('cancel this payment')).toHaveCount(twice ? 1 : 0);
      await page.unroute('**/api/payments/*/allocations');
      await page.reload();
      const line = main(page).locator('.admin-notice', { hasText: 'This supplier has money not yet applied: payment' });
      await expect(line).toContainText('₹40.00');
      await expect(line.getByRole('link')).toBeVisible();
    });
  }
});
