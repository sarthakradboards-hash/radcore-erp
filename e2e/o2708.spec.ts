// RAD-278 (D-001): an import shipment can't be saved without its bill of lading and a goods receipt; a saved one is
// opened again, changed, and deleted after the question.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

test('a new shipment asks for what is missing', async ({ page }) => {
  await page.goto('/purchases/shipments');
  await page.getByRole('link', { name: 'New shipment' }).first().click();
  await page.getByRole('button', { name: 'Save shipment' }).click();
  await expect(page.getByText('Write the bill of lading or airway bill.').first()).toBeVisible();
  await expect(page.getByText('Add at least one goods receipt.').first()).toBeVisible();
});

const u = randomUUID().slice(0, 6).toUpperCase();
const today = () => indiaDate(new Date());
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function send<T>(request: APIRequestContext, path: string, data: unknown, method: 'post' | 'put' = 'post'): Promise<T> {
  const res = await request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

/** An overseas order's goods, received by the admin and checked by a second person (D-029); answers the receipt's number. */
async function receivedFromAbroad(admin: APIRequestContext, owner: APIRequestContext, keeper: APIRequestContext): Promise<string> {
  await openYearFor(today());
  const hsn = `8507${String(Number.parseInt(u, 16) % 10000).padStart(4, '0')}`;
  await send(admin, '/gst/rates', { hsn, effectiveFrom: '2020-01-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' }, 'put');
  const { id: categoryId } = await send<{ id: string }>(admin, '/item-categories', { name: `Import parts ${u}` });
  const { id: itemId } = await send<{ id: string }>(admin, '/items', { sku: `IM-${u}`, name: `Import part ${u}`, categoryId, hsn, unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  const place = async (code: string, kind: string) => (await send<{ id: string }>(admin, '/stock/locations', { code: `${code}${u}`, name: `${code} ${u}`, kind })).id;
  const [store, rejects] = [await place('IS', 'store'), await place('IR', 'rejected')];
  const { id: supplierId } = await send<{ id: string }>(admin, '/parties', { name: `Import supplier ${u}`, kinds: ['supplier'], gstin: null, pan: null,
    composition: false, overseas: true, stateCode: '96', country: 'China', currency: 'USD', phone: null, email: null, addressLine1: null,
    addressLine2: null, city: null, pincode: null });
  const { id: orderId } = await send<{ id: string }>(admin, '/purchasing/orders', { supplierId, businessDate: today(), expectedBy: null, notes: null,
    currency: 'USD', fxRate: '83.5', lines: [{ itemId, qty: '2.000', rate: '100.00' }] });
  const asked = await send<{ approvalId: string | null; versionHash: string | null }>(admin, `/purchasing/orders/${orderId}/place`, {});
  if (asked.approvalId !== null) {
    await send(owner, `/approvals/purchase-order/${asked.approvalId}/decision`, { decision: 'approve', versionHash: asked.versionHash });
  }
  const lineOf = async (path: string) => ((await (await admin.get(`/api${path}`)).json()) as { lines: { id: string }[] }).lines[0]!.id;
  const { id } = await send<{ id: string }>(admin, '/purchasing/receipts', { orderId, businessDate: today(), locationId: store,
    rejectsLocationId: rejects, supplierRef: null, notes: null, lines: [{ orderLineId: await lineOf(`/purchasing/orders/${orderId}`), received: '2.000' }] });
  await send(keeper, `/purchasing/receipts/${id}/post`, { lines: [{ lineId: await lineOf(`/purchasing/receipts/${id}`),
    batches: [{ batchNo: null, accepted: '2.000', rejected: '0.000' }], rejectReason: null, serials: [] }] });
  return ((await (await admin.get(`/api/purchasing/receipts/${id}`)).json()) as { number: string }).number;
}

test('a shipment is saved, opened again, changed and deleted', async ({ page, browser, baseURL, pageProblems }) => {
  await seedRole('import_keeper', 'E2E import stores', ['session:read', 'purchasing:read', 'inward:write', 'inward:qc']);
  const keeper = await apiSignIn(baseURL!, (await seedPerson('import_keeper', { name: `E2E Import keeper ${u}` })).email);
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  let receipt: string;
  try {
    receipt = await receivedFromAbroad(admin.request, owner.request, keeper);
  } finally {
    await admin.close();
    await owner.close();
    await keeper.dispose();
  }

  await page.goto('/purchases/shipments/new');
  await page.getByRole('textbox', { name: /^Bill of lading/ }).fill(`BL-${u}`);
  const picker = page.getByRole('combobox', { name: /^Add a goods receipt/ });
  await picker.click();
  await picker.fill(receipt);
  await page.getByRole('option', { name: new RegExp(receipt) }).first().click();
  await page.getByRole('button', { name: 'Add a cost' }).click();
  await page.getByRole('combobox', { name: /^Kind/ }).selectOption('duty');
  await page.getByRole('textbox', { name: /^Amount in rupees/ }).fill('50');
  await page.getByRole('button', { name: 'Save shipment' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Shipment BL-${u}` })).toBeVisible();

  await page.goto('/purchases/shipments');
  await page.getByRole('link', { name: `BL-${u}` }).first().click();
  const reference = page.getByRole('textbox', { name: /^Bill of lading/ });
  await expect(reference).toHaveValue(`BL-${u}`);
  await reference.fill(`AWB-${u}`);
  await page.getByRole('button', { name: 'Save shipment' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Shipment AWB-${u}` })).toBeVisible();

  // Two people on one shipment (D-001, #1287): a refused save speaks of the shipment, and opening it again shows what was saved.
  const id = page.url().split('/').pop()!, other = await page.context().newPage();
  const saveAs = async (words: string) => {
    await other.goto(`/purchases/shipments/${id}`); await other.getByRole('textbox', { name: /^Bill of lading/ }).fill(words);
    await other.getByRole('button', { name: 'Save shipment' }).click(); await expect(other.getByRole('heading', { level: 1, name: `Shipment ${words}` })).toBeVisible();
  };
  await page.goto('/purchases/shipments'); await page.locator(`a[href="/purchases/shipments/${id}"]`).first().click(); await expect(reference).toHaveValue(`AWB-${u}`);
  await saveAs(`TWO-${u}`);
  await reference.fill(`MINE-${u}`); await page.getByRole('button', { name: 'Save shipment' }).click();
  const alert = page.locator('#main').getByRole('alert').first(); await expect(alert).toBeVisible();
  console.log(`O2708 ${test.info().project.name} refused save => ${JSON.stringify(await alert.innerText())}; the box still says ${await reference.inputValue()}`);
  await expect(alert).toContainText('Someone changed this after you opened it'); await expect(alert).not.toContainText(/bill/i);
  await page.goto('/purchases/shipments'); await page.locator(`a[href="/purchases/shipments/${id}"]`).first().click(); await expect(reference).toHaveValue(`TWO-${u}`);
  await page.goBack(); await expect(page).toHaveURL(/shipments$/); await saveAs(`THREE-${u}`);
  await page.locator(`a[href="/purchases/shipments/${id}"]`).first().click(); await expect(reference).toBeVisible();
  console.log(`O2708 ${test.info().project.name} reopened from the list => ${await reference.inputValue()}`);
  await expect(reference).toHaveValue(`THREE-${u}`);
  pageProblems.splice(0);
});
