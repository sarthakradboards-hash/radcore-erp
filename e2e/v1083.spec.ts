// Test round only, never merged (radcore-erp#1083): a goods receipt asks about a challan number already used. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { as, btn, call, enc, main, narrow, today } from './o3.ts';
import { apiSignIn, seedPerson } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), STORE = `C store ${u}`;
const say = (what: string, v: unknown) => console.log(`O1083 ${what} => ${JSON.stringify(v)}`);
const box = (page: Page) => page.getByLabel(/^Supplier’s challan/);

test('1083 a used challan number is asked about once, saved on going on, and never asked about for another supplier', async ({ page, baseURL }) => {
  await openYearFor(today); const { api: r } = await as(page, baseURL!, 'admin'), o = await apiSignIn(baseURL!, (await seedPerson('owner', { name: `C owner ${u}` })).email);
  const categoryId = (await call<{ id: string }>(r, 'post', '/item-categories', { name: `C goods ${u}` })).id, locationId = (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `C-${u}`, name: STORE, kind: 'store' })).id;
  await call(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const itemId = (await call<{ id: string }>(r, 'post', '/items', { sku: `C-${u}`, name: `C part ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '10' })).id;
  const placed = async (name: string) => {
    const supplierId = (await call<{ id: string }>(r, 'post', '/parties', { name, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Test Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    const order = async () => { const { id } = await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId, qty: '50', rate: '10' }] });
      const asked = await call<{ approvalId: string | null; versionHash: string | null }>(r, 'post', `/purchasing/orders/${id}/place`, { id }); if (asked.approvalId) await call(o, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash });
      return { id, line: (await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${id}?input=${enc({ id })}`)).lines[0]!.id }; };
    return { first: await order(), second: await order() };
  };
  const a = await placed(`C supplier A ${u}`), b = await placed(`C supplier B ${u}`);
  type Rec = { id: string; number: string | null; supplierRef: string | null; status: string; lines: { id: string; received: string }[] };
  const receipt = (id: string) => call<Rec>(r, 'get', `/purchasing/receipts/${id}?input=${enc({ id })}`);
  const open = async (po: { id: string }, ref: string) => { await page.goto(`/purchases/receipts/new?orderId=${po.id}`); await expect(page.getByLabel('Received')).toHaveValue(/\d/); await page.getByLabel('Accepted goods go to').selectOption({ label: STORE }); await box(page).fill(ref); await page.getByLabel('Received').fill('2'); };
  const save = () => btn(page, 'Save the arrival').click(), saved = async () => { await expect(page).toHaveURL(/\/purchases\/receipts\/[0-9a-f-]{36}$/); return new URL(page.url()).pathname.split('/').pop()!; };
  const asked = async (which: RegExp) => { await expect(main(page)).toContainText('If this is a different delivery, save again'); say('the question', (await main(page).locator('.kit-field-error, [role=alert]').allInnerTexts()).filter((x) => x.trim() !== '')); await expect(box(page)).toHaveAccessibleDescription(which); await expect(page).toHaveURL(/\/receipts\/(new|[0-9a-f-]{36}\/edit)/); };

  // First use: no question. Posted, so that it has a number to be named by.
  const ref = `DC 77/${u}`; await open(a.first, ref); await save(); const first = await saved(); const line = (await receipt(first)).lines[0]!.id;
  // Against a draft, which has no number yet.
  await open(a.first, ref); await save(); await asked(/already on a receipt draft dated /);
  await call(r, 'post', `/purchasing/receipts/${first}/post`, { id: first, lines: [{ lineId: line, batches: [{ batchNo: null, accepted: '2', rejected: '0' }], serials: [], rejectReason: null }] }); const number = (await receipt(first)).number!; say('the first receipt', number);
  // Same supplier's other order, written in small letters without the space: asked, nothing typed is lost, and nothing is saved.
  const loose = `dc77/${u.toLowerCase()}`; const count = async () => (await call<{ items: unknown[] }>(r, 'get', `/purchasing/receipts?input=${enc({ filter: {}, limit: 100 })}`)).items.length; const before = await count();
  await open(a.second, loose); await save(); await asked(new RegExp(`already on ${number.replaceAll('/', '\\/')}`)); expect(await count()).toBe(before); await expect(box(page)).toHaveValue(loose); await expect(page.getByLabel('Received')).toHaveValue('2'); await expect(page.getByLabel('Accepted goods go to').locator('option:checked')).toHaveText(STORE); await narrow(page);
  // A number of another receipt typed next isn't waved through by the first answer; the first one, typed again, is asked about afresh or saved.
  const other = `DC-88/${u}`; await call(r, 'post', '/purchasing/receipts', { orderId: a.first.id, businessDate: today, locationId, supplierRef: other, notes: null, lines: [{ orderLineId: a.first.line, received: '1' }] });
  await box(page).fill(other); await save(); await asked(/already on a receipt draft/); expect(await count()).toBe(before + 1);
  // "Go on": the same number, saved again.
  await box(page).fill(loose); await save(); await expect.poll(async () => /\/receipts\/new/.test(page.url()) && (await main(page).innerText()).includes('save again') ? 'asked' : /\/receipts\/new/.test(page.url()) ? 'waiting' : 'saved').not.toBe('waiting'); if (page.url().includes('/new')) { await asked(/already on /); await save(); }
  const second = await saved(); expect((await receipt(second)).supplierRef).toBe(loose); expect((await receipt(second)).status).toBe('draft'); await expect(main(page)).toContainText(loose);
  // The draft edited: its own number, kept, isn't asked about; a taken one is, then saved on going on.
  await page.goto(`/purchases/receipts/${second}/edit`); await expect(box(page)).toHaveValue(loose); await page.getByLabel('Received').fill('3'); await main(page).locator('form button[type=submit]').last().click(); expect(await saved()).toBe(second); await expect.poll(async () => Number((await receipt(second)).lines[0]!.received)).toBe(3);
  await page.goto(`/purchases/receipts/${second}/edit`); await box(page).fill(other.toLowerCase()); const submit = main(page).locator('form button[type=submit]').last(); await submit.click(); await asked(/already on a receipt draft/); expect((await receipt(second)).supplierRef).toBe(loose); await submit.click(); await saved(); expect((await receipt(second)).supplierRef).toBe(other.toLowerCase());
  // Another supplier's same number, and no number at all, twice: no question.
  await open(b.first, ref); await save(); const theirs = await saved(); expect((await receipt(theirs)).supplierRef).toBe(ref); for (let i = 0; i < 2; i++) { await open(b.first, ''); await save(); expect((await receipt(await saved())).supplierRef).toBeNull(); }
  // A cancelled receipt's number is free again.
  await call(r, 'post', `/purchasing/receipts/${first}/cancel`, { id: first, businessDate: today, reason: 'E2E: entered wrongly' }); await open(a.second, ref); await save(); await saved();
  await o.dispose();
});
