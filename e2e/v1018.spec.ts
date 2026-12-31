// Test round only, never merged (radcore-erp#1018): the supplier bill form's worked-out totals and GSTIN on file. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { formatMoney } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, btn, call, enc, main, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase();
const tag = () => randomUUID().slice(0, 6).toUpperCase();
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const rs = (v: string) => formatMoney(v);
const say = (what: string, v: unknown) => console.log(`O1018 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let api: APIRequestContext;
let account = '', category = '', itemA = '', itemB = '', section = '', locationId = '', rejectsLocationId = '';
const CATEGORY = `D category ${u}`, ACCOUNT = `D cost ${u}`;

const newGstin = (state = '27') => { const f = `${state}AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${'ABCDEFGH'[randomBytes(1)[0]! % 8]!}1Z`; return `${f}${gstinCheckChar(f)}`; };
type Supplier = { id: string; name: string; gstin: string | null };
async function supplier(name: string, o: { state?: string; gstin?: null; composition?: boolean } = {}): Promise<Supplier> {
  const state = o.state ?? '27', gstin = o.gstin === null ? null : newGstin(state);
  const { id } = await call<{ id: string }>(api, 'post', '/parties', { name, kinds: ['supplier'], gstin, pan: gstin?.slice(2, 12) ?? null, composition: o.composition ?? false, stateCode: state,
    phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  return { id, name, gstin };
}
const rate = (hsn: string, from: string, r: string) => call(api, 'put', '/gst/rates', { hsn, effectiveFrom: from, rate: r, source: 'E2E notification', note: null, reason: 'E2E: GST rate' });

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(240_000);
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `D setup ${u}` })).email);
  for (const d of [today, day(1)]) await openYearFor(d);
  const chart = await call<{ items: { id: string; type: string; controlKind: string }[] }>(api, 'get', `/accounts?input=${enc({})}`);
  account = (await call<{ id: string }>(api, 'post', '/accounts', { name: ACCOUNT, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id })).id;
  category = (await call<{ id: string }>(api, 'post', '/expense-categories', { name: CATEGORY, credit: 'allowed', blockedClause: null, accountIds: [account] })).id; void category;
  await rate('73181500', '2020-01-01', '5'); await rate('73182100', '2020-01-01', '18'); await rate('998719', '2020-01-01', '18'); await rate('998211', '2020-01-01', '18');
  await rate('998721', '2020-01-01', '18'); await rate('998721', today, '28');
  const goods = await call<{ id: string }>(api, 'post', '/item-categories', { name: `D goods ${u}` });
  const item = async (k: string, hsn: string) => (await call<{ id: string }>(api, 'post', '/items', { sku: `D${k}-${u}`, name: `D part ${k} ${u}`, categoryId: goods.id, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' })).id;
  itemA = await item('A', '73181500'); itemB = await item('B', '73182100');
  const place = async (code: string, kind: string) => (await call<{ id: string }>(api, 'post', '/stock/locations', { code: `${code}-${u}`, name: `${code} ${u}`, kind })).id;
  locationId = await place('DS', 'store'); rejectsLocationId = await place('DR', 'rejected');
  section = String((await sql(`select id from radcore.tds_sections where code = '194C-O'`))[0]!['id']);
});
test.afterAll(async () => { await api?.dispose(); });

/** An order of 3 of A at 350.00 and 2 of B at 1,250.50, all of it in and accepted. */
async function received(browser: Browser, baseURL: string, s: Supplier) {
  const order = await call<{ id: string }>(api, 'post', '/purchasing/orders', { supplierId: s.id, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: itemA, qty: '3.000', rate: '350.00' }, { itemId: itemB, qty: '2.000', rate: '1250.50' }] });
  const asked = await call<{ approvalId: string | null; versionHash: string | null }>(api, 'post', `/purchasing/orders/${order.id}/place`, {});
  if (asked.approvalId !== null) { const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL }); await call(owner.request, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash }); await owner.close(); }
  const po = (await call<{ lines: { id: string }[] }>(api, 'get', `/purchasing/orders/${order.id}`)).lines;
  const receipt = await call<{ id: string }>(api, 'post', '/purchasing/receipts', { orderId: order.id, businessDate: today, locationId, rejectsLocationId, supplierRef: null, notes: null, lines: [{ orderLineId: po[0]!.id, received: '3.000' }, { orderLineId: po[1]!.id, received: '2.000' }] });
  const ls = (await call<{ lines: { id: string; orderLineId: string }[] }>(api, 'get', `/purchasing/receipts/${receipt.id}`)).lines;
  await call(api, 'post', `/purchasing/receipts/${receipt.id}/post`, { lines: ls.map((l) => ({ lineId: l.id, batches: [{ batchNo: null, accepted: l.orderLineId === po[0]!.id ? '3.000' : '2.000', rejected: '0.000' }], rejectReason: null, serials: [] })) });
  return { orderId: order.id, receiptId: receipt.id };
}
const box = (p: Page) => p.locator('section[aria-labelledby="bill-worked"]');
const row = (p: Page, n: number) => main(p).getByRole('group', { name: new RegExp(`^Line ${n}: `) });
const said = (p: Page, n: number) => row(p, n).locator('p.kit-field-hint').filter({ hasText: /^Taxable / });
const foot = (p: Page) => main(p).locator('.kit-save-bar'), sum = (p: Page) => foot(p).locator('.bill-total span').last(), sub = (p: Page) => foot(p).locator('.kit-field-hint');
const NEEDS = 'The worked-out total shows once the supplier, their bill date and every line’s figures are in.';
const DIFFERS = 'This differs from the one on file, so the bill won’t save.';
type Figures = Record<string, string>;
const LABELS = ['Taxable value', 'CGST', 'SGST', 'IGST', 'Round-off', 'Total'];
const figures = (list: ReturnType<Page['locator']>) => list.evaluate((dl) => Object.fromEntries([...dl.querySelectorAll('dt')].map((d) => [d.textContent!.trim(), d.nextElementSibling!.textContent!.trim()])));
const want = (v: (string | null)[]): Figures => Object.fromEntries(LABELS.flatMap((l, i) => (v[i] == null ? [] : [[l, rs(v[i]!)]])));
const formSays = async (p: Page, v: (string | null)[], when: string) => { await expect.poll(async () => (await box(p).locator('dl').count() === 0 ? {} : figures(box(p).locator('dl'))), { message: `${when}: on the form`, timeout: 15_000 }).toEqual(want(v)); await expect(sum(p), `${when}: beside Save`).toHaveText(v[5] == null ? '—' : rs(v[5])); };
const pageSays = async (p: Page, v: (string | null)[], when: string) => { const dl = main(p).locator('dl.admin-facts[aria-label^="Amounts of"]'); await expect.poll(() => figures(dl), { message: `${when}: on the bill’s page`, timeout: 15_000 }).toEqual(want(v)); };
const stated = (p: Page) => p.getByLabel('Total on the supplier’s bill'), gst = (p: Page) => p.getByLabel('Supplier’s GSTIN'), dated = (p: Page) => p.getByLabel('Supplier’s invoice date');
const saveIt = async (p: Page) => { await btn(p, 'Save the draft').click(); await expect(p).toHaveURL(/\/purchases\/bills\/[0-9a-f-]{36}$/); return new URL(p.url()).pathname.split('/').at(-1)!; };
const confirm = async (p: Page) => { await btn(p, 'Confirm').click(); await p.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click(); };
async function choose(p: Page, name: string) { const c = p.getByRole('combobox', { name: 'Supplier' }); await c.fill(name); await p.getByRole('option', { name: new RegExp(name) }).first().click(); }
async function charge(p: Page, n: number, hsn: string, v: string, o: { category?: boolean; what?: string } = {}) {
  await btn(p, 'Add a charge').click(); const l = row(p, n); await l.getByLabel('What it’s for').fill(o.what ?? 'Freight to Pune'); await l.getByLabel('HSN or SAC').fill(hsn); await l.getByLabel('Amount before GST').fill(v);
  if (o.category === true) { await l.getByLabel('Expense category').selectOption({ label: CATEGORY }); await l.getByLabel('Posts to').selectOption({ label: ACCOUNT }); }
}
/** The supplier's paper, already checked: the one step answered in the browser, as the repo's own bill tests do. */
async function attach(p: Page) {
  const id = await seedReadyFile('purchase_bill'), bucket = `http://127.0.0.1:${process.env['E2E_S3_PORT'] ?? 8333}/radcore-files`;
  await p.route('**/api/files/purchase-bill', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, url: bucket, fields: { key: `purchase_bill/${id}` } }) }) : r.continue()));
  await p.route(bucket, (r) => r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }));
  await p.route(`**/api/files/purchase-bill/${id}/confirm`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'checking' }) }));
  await p.getByLabel('Supplier’s bill', { exact: true }).setInputFiles({ name: 'bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
  await expect(p.getByText('Their bill is attached. Choose another file to replace it.')).toBeVisible();
}
const stored = async (id: string) => (await sql('select status, taxable::text, cgst::text, sgst::text, igst::text, round_off::text, total::text from radcore.purchase_bills where id = $1', [id]))[0]!;
const wrong = (p: Page) => p.evaluate(() => {
  const out: string[] = [], over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const name = (e: Element) => `${e.tagName} "${(e.textContent ?? '').trim().slice(0, 40)}"`;
  for (const b of document.querySelectorAll('.kit-table-scroll')) if (b.scrollWidth > b.clientWidth + 1) out.push(`a table swipes sideways ${b.scrollWidth}/${b.clientWidth}`);
  const root = document.querySelector('[role=dialog]') ?? document.querySelector('#main')!, edge = root.getBoundingClientRect();
  const leaf = [...root.querySelectorAll<HTMLElement>('td, th, dd, dt, button, input, select, a, legend, label, .bill-total span')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.closest('.visually-hidden') === null && getComputedStyle(e).clipPath === 'none' && (e.closest('thead') === null || getComputedStyle(e.closest('thead')!).clipPath === 'none') && getComputedStyle(e).visibility !== 'hidden'; });
  for (const e of leaf) { const g = document.createRange(); g.selectNodeContents(e); const q = g.getBoundingClientRect(), r = e.getBoundingClientRect(); const lim = e.closest('.kit-save-bar') === null ? edge.right : innerWidth; if (r.right > lim + 1 || q.right > lim + 1) out.push(`${name(e)} goes past the edge`);
    if (e.matches('input:not([type=date], [type=file], [role=combobox]), select, button') && e.scrollWidth > e.clientWidth + 2) out.push(`${name(e)} ${(e as HTMLInputElement).value ?? ''} cut off ${e.scrollWidth}/${e.clientWidth}`);
    // A sum or a date is never broken over two lines.
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n !== null; n = w.nextNode()) for (const m of (n.textContent ?? '').matchAll(/₹[\d,.]+|\d\d-\d\d-\d{4}/g)) { g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); if (new Set([...g.getClientRects()].map((c) => Math.round(c.top))).size > 1) out.push(`${m[0]} is broken in ${name(e)}`); } }
  for (const e of document.querySelectorAll<HTMLElement>('#main td')) { const q = e.getBoundingClientRect(), n = (e.textContent ?? '').trim().length; if (n > 6 && q.height > 130 && q.width < 150 && document.querySelector('[role=dialog]') === null) out.push(`${name(e)} squeezed to ${Math.round(q.width)} wide, ${Math.round(q.height)} tall`); }
  return [...new Set(out)];
});

// 3 of A at 333.33 (350.00 on the order, less the supplier's discount) at 5%, 2 of B at 1,250.50 at 18%, freight 60.75 at 18%: taxable 999.99 + 2,501.00 + 60.75 = 3,561.74.
// In the state: CGST = SGST = 25.00 + 225.09 + 5.47 = 255.56; 4,072.86, so 4,073.00. From another: IGST 50.00 + 450.18 + 10.94 = 511.12, the same total.
// No GST from an unregistered supplier or one on composition: 3,561.74, so 3,562.00.
const TAXED = ['Taxable ₹999.99, with GST ₹1,049.99', 'Taxable ₹2,501.00, with GST ₹2,951.18', 'Taxable ₹60.75, with GST ₹71.69'];
const PLAIN = ['Taxable ₹999.99, with GST ₹999.99', 'Taxable ₹2,501.00, with GST ₹2,501.00', 'Taxable ₹60.75, with GST ₹60.75'];
for (const [what, o, width, totals, lines, paper, all] of [
  ['in the state', {}, 1366, ['3561.74', '255.56', '255.56', '0.00', '0.14', '4073.00'], TAXED, '4072.86', '4073.00'],
  ['from another state', { state: '29' }, 390, ['3561.74', '0.00', '0.00', '511.12', '0.14', '4073.00'], TAXED, '4073.00', '4073.00'],
  ['unregistered', { gstin: null }, 320, ['3561.74', '0.00', '0.00', '0.00', '0.26', '3562.00'], PLAIN, '3561.74', '3562.00'],
  ['on composition', { composition: true }, 390, ['3561.74', '0.00', '0.00', '0.00', '0.26', '3562.00'], PLAIN, '3562.00', '3562.00'],
] as const) test(`1018-1 a supplier ${what}, at ${width}: the form, the draft, its edit form and the posted bill all say the same`, async ({ page, browser, baseURL }) => {
  const s = await supplier(`D ${what} ${tag()}`, o), r = await received(browser, baseURL!, s); await page.setViewportSize({ width, height: 800 });
  await page.goto(`/purchases/bills/new?orderId=${r.orderId}&receiptId=${r.receiptId}`); await expect(box(page)).toContainText(NEEDS);
  await expect(main(page)).toContainText(s.gstin === null ? 'This supplier has no GSTIN on file.' : `On file for this supplier: ${s.gstin}`); await expect(gst(page), 'the GSTIN isn’t filled in').toHaveValue('');
  await dated(page).fill(today); await row(page, 1).getByLabel(/^Billed rate/).fill('333.33'); await btn(page, 'Add a note').click(); await page.getByRole('textbox', { name: 'Note', exact: true }).fill('A note among the lines');
  await charge(page, 3, '998719', '60.75'); await formSays(page, [...totals], what); for (const n of [1, 2, 3]) await expect(said(page, n)).toHaveText(lines[n - 1]!);
  await page.getByLabel('Supplier’s invoice number').fill(`INV-${tag()}`); if (s.gstin !== null) await gst(page).fill(s.gstin); await stated(page).fill(paper); await attach(page); await expect(main(page)).not.toContainText(DIFFERS);
  const id = await saveIt(page); await pageSays(page, [...totals], 'the draft'); await page.goto(`/purchases/bills/${id}/edit`); await formSays(page, [...totals], 'edited'); for (const n of [1, 2, 3]) await expect(said(page, n)).toHaveText(lines[n - 1]!);
  await page.goto(`/purchases/bills/${id}`); await confirm(page); await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 20_000 }); await expect(btn(page, 'Confirm')).toHaveCount(0); await pageSays(page, [...totals], 'posted');
  const db = await stored(id); say(`${what}, stored`, db); expect(db).toEqual({ status: 'posted', taxable: totals[0], cgst: totals[1], sgst: totals[2], igst: totals[3], round_off: totals[4], total: all });
  const [owed] = await sql(`select (sum(l.credit) - sum(l.debit))::numeric(18, 2)::text v from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id where a.system_key = 'creditors' and l.party_id = $1`, [s.id]); expect(owed!['v'], 'owed to the supplier').toBe(all);
});
test.describe('1018 refusals', () => { test.use({ expectedStatuses: [400, 409, 422] });
test('1018-2 a service with TDS: the form shows the bill’s total; a stated total a rupee off is refused, 0.99 off is not', async ({ page }) => {
  // 40,000.00 at 18% is 47,200.00; TDS 2% of 40,000.00 is 800.00, so 46,400.00 is owed.
  const s = await supplier(`D tds ${tag()}`); await call(api, 'put', `/parties/${s.id}/tds`, { id: s.id, defaultSectionId: section, panInoperative: false, reason: 'E2E: contractor' });
  const T = ['40000.00', '3600.00', '3600.00', '0.00', '0.00', '47200.00']; await page.goto('/purchases/bills/new'); await choose(page, s.name); await dated(page).fill(today); await charge(page, 1, '998719', '40000', { category: true, what: 'Repair work' });
  await formSays(page, T, 'TDS'); await expect(box(page)).toContainText('This total is before TDS: tax may be held back at posting, out of what you pay.'); await expect(sub(page)).toHaveText('Before TDS'); say('with TDS, the form', (await box(page).innerText()).replace(/\s+/g, ' ')); await page.getByLabel('Supplier’s invoice number').fill(`INV-${tag()}`); await gst(page).fill(s.gstin!); await stated(page).fill('47201.00'); await attach(page); await expect(box(page).getByRole('alert')).toContainText('works out at 47200.00, not the 47201.00'); await expect(sub(page)).toHaveText('Differs from the total on their bill'); await stated(page).fill('47199.01'); await formSays(page, T, 'near enough'); await expect(box(page).getByRole('alert')).toHaveCount(0); await stated(page).fill('47201.00'); await expect(box(page).getByRole('alert')).toBeVisible();
  say('a total that doesn’t match, on the form', (await box(page).innerText()).replace(/\s+/g, ' ')); const id = await saveIt(page); await pageSays(page, T, 'the draft'); await confirm(page);
  await expect(page.getByRole('dialog')).toContainText('The worked-out total doesn’t match the total on the supplier’s bill.'); expect((await stored(id))['status']).toBe('draft');
  await page.goto(`/purchases/bills/${id}/edit`); await formSays(page, T, 'edited'); await stated(page).fill('47199.01'); await saveIt(page); await confirm(page); await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 20_000 });
  await pageSays(page, T, 'posted'); await expect(main(page).locator('dt:text-is("TDS held back") + dd')).toHaveText(rs('800')); await expect(main(page).locator('dt:text-is("Amount due") + dd')).toHaveText(rs('46400')); expect(await stored(id)).toMatchObject({ status: 'posted', total: '47200.00' });
});
test('1018-3 the GSTIN box: another’s, half of one, small letters, none, and the next supplier’s', async ({ page }) => {
  const s = await supplier(`D gstin ${tag()}`), other = await supplier(`D other ${tag()}`), none = await supplier(`D none ${tag()}`, { gstin: null });
  await page.goto('/purchases/bills/new'); await expect(main(page)).not.toContainText('On file for this supplier'); await choose(page, s.name); await expect(main(page)).toContainText(`On file for this supplier: ${s.gstin}`); await dated(page).fill(today); await charge(page, 1, '998719', '100', { category: true });
  await page.getByLabel('Supplier’s invoice number').fill(`INV-${tag()}`); await stated(page).fill('118'); const REFUSED = 'That GSTIN isn’t the supplier’s on record.';
  await gst(page).fill(other.gstin!); await expect(main(page)).toContainText(DIFFERS); await btn(page, 'Save the draft').click(); await expect(main(page)).toContainText(REFUSED); say('another’s GSTIN, on the box', await gst(page).evaluate((e) => [e.getAttribute('aria-invalid'), document.activeElement === e, e.closest('.kit-field')!.parentElement!.innerText]));
  await gst(page).fill(s.gstin!.slice(0, 9)); await expect(main(page)).not.toContainText(DIFFERS); await btn(page, 'Save the draft').click(); await expect(gst(page)).toHaveAttribute('aria-invalid', 'true'); say('half a GSTIN', await main(page).locator('.kit-field-error').allInnerTexts());
  await gst(page).fill(''); await expect(main(page)).not.toContainText(DIFFERS); await btn(page, 'Save the draft').click(); await expect(gst(page)).toHaveAttribute('aria-invalid', 'true'); say('no GSTIN typed though one is on file', await main(page).locator('.kit-field-error, .kit-form-alert').allInnerTexts()); await expect(page).toHaveURL(/\/new$/);
  await gst(page).fill(s.gstin!.toLowerCase()); await expect(main(page)).not.toContainText(DIFFERS);
  await choose(page, none.name); await expect(main(page)).toContainText('This supplier has no GSTIN on file.'); await expect(main(page)).toContainText(DIFFERS); await expect(main(page)).not.toContainText(`On file for this supplier: ${s.gstin}`); await formSays(page, ['100.00', '0.00', '0.00', '0.00', '0.00', '100.00'], 'the next supplier has no GST');
  await choose(page, s.name); await formSays(page, ['100.00', '9.00', '9.00', '0.00', '0.00', '118.00'], 'back again'); await expect(main(page)).not.toContainText(DIFFERS); const id = await saveIt(page); expect((await sql('select supplier_gstin from radcore.purchase_bills where id = $1', [id]))[0]!['supplier_gstin']).toBe(s.gstin);
});
test('1018-4 no GST rate, a rate that changes on the bill’s date, and tax that is ours to pay', async ({ page }) => {
  const s = await supplier(`D rates ${tag()}`); await page.goto('/purchases/bills/new'); await choose(page, s.name); await dated(page).fill(today); await charge(page, 1, '991234', '500.50', { category: true }); await charge(page, 2, '998719', '1000', { category: true });
  await formSays(page, ['1500.50', null, null, null, null, null], 'no rate'); await expect(box(page)).toContainText('No GST rate covers HSN 991234'); await expect(said(page, 1)).toHaveText('Taxable ₹500.50'); await expect(said(page, 2)).toHaveText('Taxable ₹1,000.00'); await expect(sub(page)).toContainText('No GST rate covers HSN 991234'); for (const [w, h] of [[1366, 768], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await row(page, 2).getByLabel('Amount before GST').click(); const c = await covered(page); say(`no rate at ${w}: the foot`, [await foot(page).boundingBox(), c]); expect(c).toBe(''); expect(await wrong(page), `no rate at ${w}`).toEqual([]); } await page.setViewportSize({ width: 1366, height: 768 }); say('no rate', (await box(page).innerText()).replace(/\s+/g, ' '));
  await page.getByLabel('Supplier’s invoice number').fill(`INV-${tag()}`); await gst(page).fill(s.gstin!); await stated(page).fill('1770'); await attach(page); const id = await saveIt(page); await pageSays(page, ['1500.50', null, null, null, null, null], 'the draft'); await expect(main(page)).toContainText('No GST rate covers HSN 991234');
  await btn(page, 'Confirm').click(); await expect(page.getByRole('alert').filter({ hasText: 'No GST rate covers HSN 991234' })).toBeVisible(); await expect(page.getByRole('dialog')).toHaveCount(0); say('confirm with no rate', await page.getByRole('alert').allInnerTexts()); expect((await stored(id))['status']).toBe('draft');
  // 18% to yesterday, 28% from today.
  await page.goto('/purchases/bills/new'); await choose(page, s.name); await dated(page).fill(day(1)); await charge(page, 1, '998721', '1000', { category: true }); await formSays(page, ['1000.00', '90.00', '90.00', '0.00', '0.00', '1180.00'], 'yesterday’s rate'); await dated(page).fill(today); await formSays(page, ['1000.00', '140.00', '140.00', '0.00', '0.00', '1280.00'], 'today’s rate');
  // Legal services: 18% on 10,000.00 is ours, 900.00 + 900.00, and the bill is 10,000.00.
  const l = row(page, 1); await l.getByLabel('HSN or SAC').fill('998211'); await l.getByLabel('Amount before GST').fill('10000'); const R = ['10000.00', '0.00', '0.00', '0.00', '0.00', '10000.00']; await formSays(page, R, 'reverse charge'); await expect(box(page)).toContainText(/GST we pay \(reverse charge\).*900\.00.*900\.00/); say('reverse charge', [(await box(page).innerText()).replace(/\s+/g, ' '), await said(page, 1).innerText()]); await stated(page).fill('11800'); await expect(box(page).getByRole('alert')).toBeVisible(); say('their bill charges the tax too', await box(page).getByRole('alert').innerText());
  await page.getByLabel('Supplier’s invoice number').fill(`INV-${tag()}`); await gst(page).fill(s.gstin!); await stated(page).fill('10000'); await attach(page); const own = await saveIt(page); await pageSays(page, R, 'the draft'); await confirm(page); await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 20_000 }); await pageSays(page, R, 'posted'); expect(await stored(own)).toMatchObject({ status: 'posted', total: '10000.00' });
});
});
test.describe('1018 typing', () => { test.use({ expectedStatuses: [503] });
test('1018-5 while typing: nothing old under new figures, a late answer, a failed one, a line taken away', async ({ page }) => {
  const s = await supplier(`D typing ${tag()}`); await page.goto('/purchases/bills/new'); await choose(page, s.name); await dated(page).fill(today); await charge(page, 1, '998719', '1000'); await charge(page, 2, '998719', '200', { what: 'Packing' });
  await formSays(page, ['1200.00', '108.00', '108.00', '0.00', '0.00', '1416.00'], 'two charges'); const a = row(page, 1).getByLabel('Amount before GST');
  const now = async () => ({ total: await box(page).innerText().then((x) => x.replace(/\s+/g, ' ')), first: await said(page, 1).allInnerTexts(), foot: (await foot(page).innerText()).replace(/\s+/g, ' ') });
  await a.fill('5000'); const soon: unknown[] = []; for (let i = 0; i < 6; i++) { soon.push(await now()); await page.waitForTimeout(200); } say('just after 1,000 became 5,000', soon); expect(JSON.stringify(soon), 'old figures under new ones').not.toMatch(/1,416\.00|₹1,000\.00/); expect(JSON.stringify(soon)).toContain('Working it out…'); await formSays(page, ['5200.00', '468.00', '468.00', '0.00', '0.00', '6136.00'], 'retyped'); await expect(a).toBeFocused();
  await a.fill(''); await expect(box(page)).toContainText(NEEDS); await expect(sub(page)).toHaveText('Shows once the supplier, their bill date and every line are in'); await expect(sum(page)).toHaveText('—'); await expect(box(page).locator('dl')).toHaveCount(0); await expect(said(page, 1)).toHaveCount(0); await a.fill('12.345'); await page.waitForTimeout(1200); say('12.345', await now()); await a.fill('-5'); await page.waitForTimeout(1200); say('-5', await now()); await a.fill('0'); await page.waitForTimeout(1200); say('0', await now());
  let n = 0; await page.route('**/api/purchasing/bills/preview*', async (r) => { if (n++ === 0) await new Promise((z) => setTimeout(z, 4000)); await r.continue().catch(() => undefined); });
  await a.fill('700'); await page.waitForTimeout(1000); const awaited = await now(); say('while the answer is awaited', awaited); expect(awaited.total).toContain('Working it out…'); await a.fill('800'); await formSays(page, ['1000.00', '90.00', '90.00', '0.00', '0.00', '1180.00'], 'the later answer'); await page.waitForTimeout(4500); await formSays(page, ['1000.00', '90.00', '90.00', '0.00', '0.00', '1180.00'], 'the late one changes nothing'); await page.unroute('**/api/purchasing/bills/preview*');
  await btn(page, 'Remove line 1').click(); await page.evaluate(() => new Promise((z) => requestAnimationFrame(() => requestAnimationFrame(z)))); const gone = await now(); say('just after line 1 went', gone); expect(JSON.stringify(gone), 'the removed line’s figures').not.toMatch(/800\.00|944\.00|1,180\.00/); await formSays(page, ['200.00', '18.00', '18.00', '0.00', '0.00', '236.00'], 'one charge'); await expect(said(page, 1)).toHaveText('Taxable ₹200.00, with GST ₹236.00');
  await page.route('**/api/purchasing/bills/preview*', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Try later', issues: [], requestId: randomUUID() }) }));
  await row(page, 1).getByLabel('Amount before GST').fill('300'); await expect(box(page).getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 30_000 }); say('a failed one', await now()); await expect(sub(page)).toHaveText('The total couldn’t be worked out just now.'); await expect(sum(page)).toHaveText('—'); await page.unroute('**/api/purchasing/bills/preview*'); await box(page).getByRole('button', { name: 'Try again' }).click(); await formSays(page, ['300.00', '27.00', '27.00', '0.00', '0.00', '354.00'], 'tried again'); await page.route('**/api/purchasing/bills/preview*', (q) => q.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'unavailable', message: 'Try later', issues: [], requestId: randomUUID() }) })); await row(page, 1).getByLabel('Amount before GST').fill('400'); await expect(box(page).getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 30_000 }); await page.getByLabel('Supplier’s invoice number').fill(`INV-${tag()}`); await gst(page).fill(s.gstin!); await stated(page).fill('472'); await saveIt(page); await pageSays(page, ['400.00', '36.00', '36.00', '0.00', '0.00', '472.00'], 'saved all the same');
});
});
test('1018-6 at 1366, 390 and 320, light and dark: nothing cut, readable, and where the totals are while a line is typed', async ({ page, browser, baseURL }) => {
  const s = await supplier(`D Bharat Precision Skateboard Components & Allied Trading Company ${tag()}`), r = await received(browser, baseURL!, s), found: string[] = [];
  await page.goto(`/purchases/bills/new?orderId=${r.orderId}&receiptId=${r.receiptId}`); await dated(page).fill(today); await charge(page, 3, '998719', '9876543.21', { category: true }); await formSays(page, ['9880094.21', '889140.23', '889140.23', '0.00', '0.33', '11658375.00'], 'long figures'); await gst(page).fill(newGstin()); await expect(main(page)).toContainText(DIFFERS);
  for (const theme of ['light', 'dark']) { await page.evaluate((x) => { localStorage.setItem('radcore-theme', x); document.documentElement.dataset['theme'] = x; }, theme);
    for (const [w, h] of [[1366, 768], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(300); for (const x of await wrong(page)) found.push(`${theme} ${w}: ${x}`); await expectAccessible(page);
      const amount = row(page, 3).getByLabel('Amount before GST'); await amount.click(); const seen = await box(page).evaluate((e) => { const q = e.getBoundingClientRect(); return { top: Math.round(q.top), bottom: Math.round(q.bottom), high: innerHeight, inView: q.bottom > 0 && q.top < innerHeight }; });
      const lineSeen = await said(page, 3).evaluate((e) => { const q = e.getBoundingClientRect(); return q.top >= 0 && q.bottom <= innerHeight; }); if (theme === 'light') say(`typing a charge at ${w}`, { totals: seen, lineSeen });
      if (theme === 'light') say(`the box at ${w}`, await box(page).locator('dt, dd').evaluateAll((es) => es.map((e) => { const q = e.getBoundingClientRect(); return `${e.textContent!.trim()} ${Math.round(q.left)},${Math.round(q.top)} ${Math.round(q.width)}x${Math.round(q.height)}`; }))); } }
  say('layout', found); expect(found).toEqual([]);
});
test.describe('1018 rights', () => { test.use({ storageState: { cookies: [], origins: [] }, expectedStatuses: [403] });
test('1018-7 who sees the figures: no purchase costs, no parties, reading only', async ({ page, baseURL }) => {
  const s = await supplier(`D rights ${tag()}`), k = u.toLowerCase().replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!), origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`;
  const input = { supplierId: s.id, supplierInvoiceDate: today, lines: [{ kind: 'charge', hsn: '998719', amount: '100.00' }] };
  for (const [name, grants, status] of [['nocost', ['session:read', 'purchasing:read', 'bills:write', 'parties:read'], 422], ['noparties', ['session:read', 'purchasing:read', 'bills:write', 'cost:read'], 200], ['reading', ['session:read', 'purchasing:read', 'cost:read', 'parties:read'], 403]] as const) {
    const key = `d_${name}_${k}`; await seedRole(key, key, grants); await page.context().clearCookies(); const { api: theirs } = await as(page, baseURL!, key);
    const res = await theirs.post('/api/purchasing/bills/preview', { data: input, headers: { 'idempotency-key': randomUUID(), origin, 'sec-fetch-site': 'same-origin' } }); say(`${name}: the preview`, [res.status(), (await res.text()).slice(0, 400)]); expect.soft(res.status(), name).toBe(status);
    await page.goto('/purchases/bills/new'); await expect(main(page)).not.toContainText('Loading'); await page.waitForTimeout(1500); say(`${name} sees`, (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 700)); await theirs.dispose(); }
  const before = Number((await sql('select count(*)::int n from radcore.purchase_bills'))[0]!['n']); await call(api, 'post', '/purchasing/bills/preview', input); expect(Number((await sql('select count(*)::int n from radcore.purchase_bills'))[0]!['n']), 'a preview stores nothing').toBe(before);
});
});
/** Whether `text` is drawn on the screen as it stands now, whole, and not under something else. */
const inView = (p: Page, text: string) => p.evaluate((x) => { const w = document.createTreeWalker(document.querySelector('#main')!, NodeFilter.SHOW_TEXT), g = document.createRange();
  for (let n = w.nextNode(); n !== null; n = w.nextNode()) { const i = (n.textContent ?? '').indexOf(x); if (i < 0) continue; g.setStart(n, i); g.setEnd(n, i + x.length); const q = g.getBoundingClientRect();
    if (q.width === 0 || q.top < 0 || q.bottom > innerHeight || q.left < 0 || q.right > innerWidth) continue; const at = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); if (at !== null && (n.parentElement!.contains(at) || at.contains(n.parentElement))) return true; }
  return false; }, text);
/** Whether the box in use is under the foot: '' when it's clear of it. */
const covered = (p: Page) => p.evaluate(() => { const e = document.activeElement as HTMLElement, f = document.querySelector('.kit-save-bar'); if (e === null || e === document.body || f === null || f.contains(e)) return ''; const q = e.getBoundingClientRect(), top = f.getBoundingClientRect().top; return q.bottom > top + 1 || q.top < 0 ? `${e.tagName} ${e.getAttribute('name') ?? e.textContent?.trim().slice(0, 30)}: ${Math.round(q.top)} to ${Math.round(q.bottom)}, foot at ${Math.round(top)}` : ''; });
test('1018-9 the foot with the keyboard, on a new bill and on the edit form, at 1366, 390 and 320', async ({ page, browser, baseURL }) => {
  const s = await supplier(`D foot ${tag()}`), r = await received(browser, baseURL!, s), under: string[] = [], found: string[] = []; await page.goto(`/purchases/bills/new?orderId=${r.orderId}&receiptId=${r.receiptId}`); await dated(page).fill(today); await expect(sum(page)).not.toHaveText('—', { timeout: 15_000 });
  const walk = async (where: string) => { await page.getByRole('combobox', { name: 'Supplier' }).focus(); await page.keyboard.press('Escape'); for (let i = 0; i < 60; i++) { await page.keyboard.press('Tab'); if (await btn(page, 'Save the draft').evaluate((e) => e === document.activeElement)) break; await page.waitForTimeout(60); const c = await covered(page); if (c !== '') under.push(`${where}: ${c}`); } await expect(btn(page, 'Save the draft'), `${where}: reached by Tab`).toBeFocused(); };
  for (const [w, h] of [[1366, 768], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await walk(`new ${w}`); await expect.soft(foot(page).getByRole('link', { name: 'Cancel' }), `one Cancel at ${w}`).toHaveCount(1); say(`new ${w}: the foot`, [await foot(page).boundingBox(), await foot(page).innerText()]); }
  say('under the foot, new', under); await page.getByLabel('Supplier’s invoice number').fill(`INV-${tag()}`); await gst(page).fill(s.gstin!); await stated(page).fill('5000'); await expect(sub(page)).toHaveText('Differs from the total on their bill'); await attach(page); const id = await saveIt(page); await page.goto(`/purchases/bills/${id}/edit`); await expect(sum(page)).not.toHaveText('—', { timeout: 15_000 });
  for (const [w, h] of [[1366, 768], [390, 844], [320, 640]] as const) { await page.setViewportSize({ width: w, height: h }); await walk(`edit ${w}`); say(`edit ${w}: the foot`, [await foot(page).boundingBox(), await foot(page).innerText(), `sub shown ${await sub(page).isVisible()}`, `Cancel links ${await foot(page).getByRole('link').count()}`]); for (const x of await wrong(page)) found.push(`edit ${w}: ${x}`); await expectAccessible(page); }
  say('under the foot', under); expect(under.filter((x) => !x.includes('Add a note'))).toEqual([]); expect(found).toEqual([]);
});
test('1018-8 the total stays in view while the last line is typed, at 1366, 390 and 320', async ({ page, browser, baseURL }) => {
  // 1,050.00 at 5% and 2,501.00 at 18%, then the charge at 18%: 1,102.50 + 2,951.18 + 118.00, 236.00 or 354.00.
  const s = await supplier(`D view ${tag()}`), r = await received(browser, baseURL!, s), missed: string[] = []; await page.goto(`/purchases/bills/new?orderId=${r.orderId}&receiptId=${r.receiptId}`); await dated(page).fill(today); await charge(page, 3, '998719', '50', { category: true });
  for (const [w, h, v, total] of [[1366, 768, '100', '4172'], [390, 844, '200', '4290'], [320, 640, '300', '4408']] as const) { await page.setViewportSize({ width: w, height: h }); const last = row(page, 3);
    for (const label of ['What it’s for', 'HSN or SAC', 'Amount before GST']) { const b = last.getByLabel(label); await b.click(); await b.press('End'); if (label === 'Amount before GST') { await b.fill(''); await b.pressSequentially(v); } else { await b.press('x'); await b.press('Backspace'); }
      if (label === 'Amount before GST') await expect(box(page)).toContainText(rs(total), { timeout: 15_000 }); else await expect(box(page).locator('dl')).toHaveCount(1); await page.waitForTimeout(900); const now = (await figures(box(page).locator('dl')))['Total']!, seen = await inView(page, now); say(`${w}: typing in “${label}”, total ${now} in view`, seen); if (!seen) missed.push(`${w}: ${label}`); await expect(sum(page)).toHaveText(now); await expect(b).toBeFocused(); const c = await covered(page); if (c !== '') missed.push(`${w}: ${label} ${c}`); }
    const first = row(page, 1).getByLabel(/^Billed rate/); await first.click(); if (!(await inView(page, rs(total)))) missed.push(`${w}: the first line`); if (await covered(page) !== '') missed.push(`${w}: the first line’s box under the foot`); }
  expect(missed, 'the total is out of view').toEqual([]);
});
test('1018-10 typing, then scrolling up to the totals before the answer lands', async ({ page, browser, baseURL }) => {
  const s = await supplier(`D scroll ${tag()}`), r = await received(browser, baseURL!, s); await page.setViewportSize({ width: 390, height: 844 }); await page.goto(`/purchases/bills/new?orderId=${r.orderId}&receiptId=${r.receiptId}`); await dated(page).fill(today); await charge(page, 3, '998719', '50', { category: true }); await expect(box(page).locator('dl')).toHaveCount(1, { timeout: 15_000 });
  const a = row(page, 3).getByLabel('Amount before GST'); await a.click(); await a.fill('100'); await box(page).evaluate((e) => e.scrollIntoView({ block: 'center' })); const y0 = await page.evaluate(() => Math.round(scrollY)); await expect(box(page).locator('dl')).toHaveCount(1, { timeout: 15_000 }); await page.waitForTimeout(300);
  say('scrolled up to read the totals, before and after the answer', [y0, await page.evaluate(() => Math.round(scrollY)), `totals in view ${await box(page).evaluate((e) => { const q = e.getBoundingClientRect(); return q.bottom > 0 && q.top < innerHeight; })}`]);
});
// second try
