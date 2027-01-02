// Test round only, never merged (RAD-278, #1325): a supplier's bill opens its file, its order, receipt and payment; attaching lands on the file box; Confirm says what applies. Made-up data.
import { randomInt, randomUUID } from 'node:crypto';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { call, enc, main, seedSales, sql, theme, today } from './o1325help.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole } from './people.ts';
test.use({ actionTimeout: 20_000 }); test.describe.configure({ mode: 'default', timeout: 300_000 });
const PAN14 = `27AAACE${randomInt(1000, 9999)}F1Z`; let GSTIN = PAN14 + gstinCheckChar(PAN14);
const BUCKET = `http://127.0.0.1:${process.env['E2E_S3_PORT'] ?? 8333}/radcore-files`, GET = 'Download their bill';
const N = (what: string, v: unknown) => console.log(`V1325 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let s: Awaited<ReturnType<typeof seedSales>>, r: APIRequestContext, o: APIRequestContext, sup = '', po = '', poNo = '', poLine = '', grn = '', grnNo = '', grnLine = '', payNo = '', payId = '', posted = '';
const looks = async (page: Page, what: string) => { const bad: string[] = []; for (const width of [1366, 390, 320]) for (const to of ['light', 'dark'] as const) { await page.setViewportSize({ width, height: 800 }); await theme(page, to); const wide = () => page.evaluate(() => { const c = document.documentElement.clientWidth, out: string[] = []; if (document.documentElement.scrollWidth > c) out.push('sideways'); for (const e of document.querySelectorAll<HTMLElement>('#main dd, #main td, #main h1, #main a, #main button')) { const b = e.getBoundingClientRect(); if (b.right > c + 0.5) out.push(`outside ${e.textContent?.slice(0, 30)}`); } return out; }); await expect.soft.poll(wide, { message: `${what} ${width}` }).toEqual([]); bad.push(...(await seriousA11yIssues(page)).map((x) => `${what} ${width} ${to}: ${String(x)}`)); if ((to === 'light') === (width !== 320) && test.info().project.name === 'chromium') await test.info().attach(`${what}_${width}_${to}`, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' }); } await theme(page, 'light'); await page.setViewportSize({ width: 1366, height: 800 }); expect.soft(bad).toEqual([]); };
const be = async (page: Page, api: APIRequestContext) => { await page.context().clearCookies(); await page.context().addCookies((await api.storageState()).cookies); };
const file = async () => { const id = await seedReadyFile('purchase_bill'), res = await r.put(`${BUCKET}/${await key(id)}`, { headers: { 'content-type': 'image/png' }, data: 'made-up picture' }); expect(res.ok(), await res.text()).toBe(true); return id; };
const key = async (id: string) => ((await sql('select store_key from radcore.files where id = $1', [id])) as unknown as { store_key: string }[])[0]!.store_key;
const draft = async (rate: string, total: string, fileId: string | null, extra: object[] = []) => (await call<{ id: string }>(r, 'post', '/purchasing/bills', { supplierId: sup, businessDate: today, supplierInvoiceNumber: `T-${randomUUID().slice(0, 6)}`, supplierInvoiceDate: today, supplierGstin: GSTIN, statedTotal: total, fileId, notes: null, lines: [{ kind: 'goods', poLineId: poLine, receiptLineId: grnLine, qty: '1.000', rate }, ...extra] })).id;
const links = async (page: Page) => (await main(page).getByRole('link', { name: /^(Purchase order|Goods receipt|Payment) / }).allInnerTexts()).map((x) => x.trim());
const active = (page: Page) => page.evaluate(() => { const a = document.activeElement as HTMLInputElement | null, b = a?.getBoundingClientRect(); return `${a?.tagName} ${a?.type ?? ''} ${b !== undefined && b.top >= 0 && b.bottom <= innerHeight ? 'seen' : 'off screen'}`; });
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000); const pan14 = `27AAACE${randomInt(1000, 9999)}F1Z`; GSTIN = pan14 + gstinCheckChar(pan14); s = await seedSales(browser, baseURL!); const person = async (role: string) => apiSignIn(baseURL!, (await seedPerson(role)).email); r = await person('admin'); o = await person('owner');
  sup = (await call<{ id: string }>(r, 'post', '/parties', { name: `Link supplier ${s.u}`, kinds: ['supplier'], gstin: GSTIN, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  po = (await call<{ id: string }>(r, 'post', '/purchasing/orders', { supplierId: sup, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: s.itemId, qty: '10.000', rate: '1000.00' }] })).id; const asked = await call<{ approvalId: string | null; versionHash: string | null }>(r, 'post', `/purchasing/orders/${po}/place`, {}); if (asked.approvalId !== null) await call(o, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash });
  const placed = await call<{ number: string; lines: { id: string }[] }>(r, 'get', `/purchasing/orders/${po}`); poNo = placed.number; poLine = placed.lines[0]!.id; const rejects = (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `LR${s.u}`, name: `Link rejects ${s.u}`, kind: 'rejected' })).id;
  grn = (await call<{ id: string }>(r, 'post', '/purchasing/receipts', { orderId: po, businessDate: today, locationId: s.locationId, rejectsLocationId: rejects, supplierRef: null, notes: null, lines: [{ orderLineId: poLine, received: '10.000' }] })).id; grnLine = (await call<{ lines: { id: string }[] }>(r, 'get', `/purchasing/receipts/${grn}`)).lines[0]!.id; await call(await person('stores'), 'post', `/purchasing/receipts/${grn}/post`, { lines: [{ lineId: grnLine, batches: [{ batchNo: null, accepted: '10.000', rejected: '0.000' }], rejectReason: null, serials: [] }] }); grnNo = (await call<{ number: string }>(r, 'get', `/purchasing/receipts/${grn}`)).number;
  posted = await draft('1000.00', '1050.00', await file()); await call(r, 'post', `/purchasing/bills/${posted}/post`, {}); const money = await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`);
  payId = (await call<{ id: string }>(r, 'post', '/payments', { kind: 'payment', partyId: sup, businessDate: today, amount: '400.00', accountId: money.items.find((a) => !a.cash)!.id, reference: `E2E NEFT ${s.u}` })).id; await call(r, 'post', `/payments/${payId}/allocations`, { id: payId, businessDate: today, lines: [{ documentTable: 'purchase_bills', documentId: posted, amount: '400.00' }] }); payNo = (await call<{ number: string }>(r, 'get', `/payments/${payId}?input=${enc({ id: payId })}`)).number;
});
const fact = (page: Page, term: string) => main(page).locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
/** Asks for a file's link as the page does. */
const link = async (api: APIRequestContext, kind: string, id: string) => { const res = await api.post(`/api/files/${kind}/${id}/download`, { data: { id }, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } }); return { status: res.status(), body: await res.text() }; };
test('D-113 a file that prints prices: offered with cost:read, neither offered nor given without it', async ({ page, baseURL, browserName }) => {
  const letters = `${s.u.toLowerCase().replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!)}`, bill = (await call<{ fileId: string }>(r, 'get', `/purchasing/bills/${posted}?input=${enc({ id: posted })}`)).fileId, credit = await seedReadyFile('supplier_credit');
  await seedRole(`blind_${letters}`, 'E2E sees no prices', ['session:read', 'purchasing:read', 'payments:read']); await seedRole(`sees_${letters}`, 'E2E sees prices', ['session:read', 'purchasing:read', 'cost:read']);
  const blind = await apiSignIn(baseURL!, (await seedPerson(`blind_${letters}`)).email), sees = await apiSignIn(baseURL!, (await seedPerson(`sees_${letters}`)).email);
  await be(page, blind); await page.goto(`/purchases/bills/${posted}`); await expect(fact(page, 'Supplier’s bill')).toHaveText('Attached'); await expect(main(page).getByRole('button', { name: GET })).toHaveCount(0);
  expect(await page.evaluate((f) => document.documentElement.outerHTML.includes(f), bill), 'the page holds no address of the file').toBe(false);
  for (const width of [1280, 320]) { await page.setViewportSize({ width, height: 800 }); expect(await seriousA11yIssues(page)).toEqual([]); } await page.setViewportSize({ width: 1280, height: 800 });
  for (const [kind, id] of [['purchase-bill', bill], ['supplier-credit', credit]] as const) {
    const no = await link(blind, kind, id), yes = await link(sees, kind, id); N(`${kind} without cost:read`, no); N(`${kind} with it`, yes.status);
    expect(no.status).toBe(403); expect(no.body).not.toContain('http'); expect(yes.status).toBe(200); expect(yes.body).toContain('http');
  }
  await be(page, sees); await page.goto(`/purchases/bills/${posted}`); const got = page.waitForEvent('download'); await fact(page, 'Supplier’s bill').getByRole('button', { name: GET }).click(); N(`${browserName} with cost:read gets`, (await got).suggestedFilename());
  expect(await links(page)).toEqual([`Purchase order ${poNo}`, `Goods receipt ${grnNo}`]);
});
test('B5 who sees what: no payments key, no cost key', async ({ page, baseURL }) => {
  const letters = s.u.toLowerCase().replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!); await seedRole(`look_${letters}`, 'E2E sees purchases only', ['session:read', 'purchasing:read']); const only = await apiSignIn(baseURL!, (await seedPerson(`look_${letters}`)).email); await be(page, only); await page.goto(`/purchases/bills/${posted}`); await expect(main(page).getByRole('link', { name: `Goods receipt ${grnNo}` })).toBeVisible();
  expect(await links(page)).toEqual([`Purchase order ${poNo}`, `Goods receipt ${grnNo}`]); const raw = (await (await only.get(`/api/purchasing/bills/${posted}?input=${enc({ id: posted })}`)).json()) as { payments: unknown[] }; expect(raw.payments).toEqual([]); N('no cost key page', (await main(page).innerText()).replaceAll('\n', ' | ').slice(0, 600));
});
test('B5 a posted, part-paid bill: its file downloads, its links open, a failed fetch is said', async ({ page, pageProblems }) => {
  await be(page, r); await page.goto(`/purchases/bills/${posted}`); await expect(main(page).getByRole('link', { name: `Payment ${payNo}` })).toBeVisible(); expect(await links(page)).toEqual([`Purchase order ${poNo}`, `Goods receipt ${grnNo}`, `Payment ${payNo}`]); await looks(page, 'posted');
  const got = page.waitForEvent('download'); await main(page).getByRole('button', { name: GET }).click(); N('file', (await got).suggestedFilename()); await expect(page).toHaveURL(new RegExp(posted));
  for (const [name, to] of [[`Purchase order ${poNo}`, `/purchases/orders/${po}`], [`Goods receipt ${grnNo}`, `/purchases/receipts/${grn}`], [`Payment ${payNo}`, `/accounts/payments/${payId}`]] as const) { await page.goto(`/purchases/bills/${posted}`); await main(page).getByRole('link', { name }).click(); await expect(page).toHaveURL(new RegExp(`${to}$`)); await expect(main(page).getByRole('heading', { level: 1 })).toContainText(name.split(' ').at(-1)!); }
  await page.goto(`/purchases/bills/${posted}`); await page.route(/\/api\/files\/purchase-bill\//, (route) => route.fulfill({ status: 422, json: { code: 'not_ready', message: 'The file is not ready', issues: [], requestId: 'x' } })); await main(page).getByRole('button', { name: GET }).click(); await expect(main(page).getByRole('alert')).toBeVisible(); N('a failed fetch says', await main(page).getByRole('alert').innerText());
  // The refusal made on purpose just above, and nothing else.
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/api\/files\/purchase-bill\/[^/]+\/download$/)]);
});
test('B6 attaching lands on the file box, from the bill and by address; Edit does not', async ({ page }) => {
  const id = await draft('1000.00', '1050.00', null); await be(page, r); await page.goto(`/purchases/bills/${id}`); await expect(main(page).getByRole('link', { name: `Goods receipt ${grnNo}` })).toBeVisible(); expect(await links(page)).toEqual([`Purchase order ${poNo}`, `Goods receipt ${grnNo}`]); await expect(main(page).getByText('Not attached')).toBeVisible(); await looks(page, 'draft');
  for (const width of [1366, 320]) { await page.setViewportSize({ width, height: 800 }); await page.goto(`/purchases/bills/${id}`); await main(page).getByRole('link', { name: 'Attach their bill' }).click(); await expect(page).toHaveURL(/\/edit#attach$/); await expect(main(page).locator('input[type="file"]')).toBeVisible(); await expect.soft.poll(() => active(page), { message: `from the bill at ${width}` }).toBe('INPUT file seen'); }
  await page.setViewportSize({ width: 1366, height: 800 }); await page.goto('/purchases/bills'); await page.goto(`/purchases/bills/${id}/edit#attach`); await expect(main(page).locator('input[type="file"]')).toBeVisible(); await expect.soft.poll(() => active(page), { message: 'by address' }).toBe('INPUT file seen'); if (test.info().project.name === 'chromium') await test.info().attach('attach', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  await page.goto(`/purchases/bills/${id}`); await main(page).getByRole('link', { name: 'Edit', exact: true }).click(); await expect(main(page).locator('input[type="file"]')).toBeVisible(); await page.waitForTimeout(800); N('plain Edit focus', await active(page)); expect.soft(await active(page)).not.toContain('INPUT file');
});
test('B8 the Confirm window says what applies, and that is what happens', async ({ page }) => {
  await be(page, r); const WITHIN = 'It’s within the tolerance, so it posts now and takes its number.', PAST = 'It’s past the tolerance, so it waits for a second person’s approval; the Owner may approve their own.';
  for (const [what, rate, total, words, after] of [['within', '1000.00', '1050.00', WITHIN, 'Posted'], ['just within', '1020.00', '1071.00', WITHIN, 'Posted'], ['past', '1100.00', '1155.00', PAST, 'waiting']] as const) { const id = await draft(rate, total, await file()); await page.goto(`/purchases/bills/${id}`); await main(page).getByRole('button', { name: 'Confirm', exact: true }).first().click(); const box = page.getByRole('dialog').or(page.getByRole('alertdialog')); await expect(box).toBeVisible(); const said = await box.innerText(); N(`${what} window`, said.replaceAll('\n', ' | ')); expect.soft(said, what).toContain(words); expect.soft(said.includes(words === WITHIN ? PAST : WITHIN)).toBe(false); if (what === 'past') expect.soft(await seriousA11yIssues(page)).toEqual([]);
    await box.getByRole('button', { name: 'Confirm', exact: true }).click(); await expect(box).toHaveCount(0); await expect.poll(async () => { const b = await call<{ status: string; awaitingApproval: boolean }>(r, 'get', `/purchasing/bills/${id}?input=${enc({ id })}`); return b.awaitingApproval ? 'waiting' : b.status === 'posted' ? 'Posted' : b.status; }, { message: what }).toBe(after); }
});

test('the ways back: order, receipt and payment to the bill', async ({ page }) => {
  await be(page, r); const number = (await call<{ number: string }>(r, 'get', `/purchasing/bills/${posted}?input=${enc({ id: posted })}`)).number;
  for (const [what, path] of [['order', `/purchases/orders/${po}`], ['receipt', `/purchases/receipts/${grn}`], ['payment', `/accounts/payments/${payId}`]] as const) {
    await page.goto(path); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForTimeout(1500);
    N(`from the ${what} back to ${number}`, await main(page).getByRole('link').evaluateAll((l) => l.map((a) => [(a.textContent ?? '').trim(), a.getAttribute('href')]).filter(([, h]) => /bills|orders|receipts|payments/.test(h ?? ''))));
  }
});
test('B8 with no file, Confirm says to attach it first', async ({ page }) => {
  const id = await draft('1000.00', '1050.00', null); await be(page, r); await page.setViewportSize({ width: 320, height: 800 }); await page.goto(`/purchases/bills/${id}`); await main(page).getByRole('button', { name: 'Confirm', exact: true }).first().click();
  const box = page.getByRole('dialog').or(page.getByRole('alertdialog')); await expect(box).toContainText('Their bill isn’t attached, so it can’t be posted yet. Attach it first.'); expect(await seriousA11yIssues(page)).toEqual([]); N('no file window', (await box.innerText()).replaceAll('\n', ' | '));
});
async function expense(fileId: string): Promise<string> {
  const chart = await call<{ items: { id: string; type: string; controlKind: string }[] }>(r, 'get', `/accounts?input=${enc({})}`);
  const { id: accountId } = await call<{ id: string }>(r, 'post', '/accounts', { name: `Link cost ${s.u}`, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id });
  const { id: categoryId } = await call<{ id: string }>(r, 'post', '/expense-categories', { name: `Link category ${s.u}`, credit: 'blocked', blockedClause: '(b)(i)', accountIds: [accountId] });
  return (await call<{ id: string }>(r, 'post', '/expenses', { businessDate: today, supplierId: s.supplierId, supplierInvoiceNumber: `EX-${s.u}`, supplierInvoiceDate: today, supplierGstin: null, payFromAccountId: null, statedTotal: '50', fileId,
    notes: null, lines: [{ categoryId, accountId, description: null, taxable: '50', gstRate: '0', cgst: '0', sgst: '0', igst: '0' }] })).id;
}
test('an expense’s file still downloads', async ({ page }) => {
  const fileId = await seedReadyFile('expense_bill'); expect((await r.put(`${BUCKET}/${await key(fileId)}`, { headers: { 'content-type': 'image/png' }, data: 'made-up picture' })).ok()).toBe(true);
  const id = await expense(fileId); await be(page, r);
  for (const width of [1280, 320]) { await page.setViewportSize({ width, height: 800 }); await page.goto(`/accounts/expenses/${id}`); const b = main(page).getByRole('button', { name: 'Download the bill' }); await expect(b).toBeVisible(); const got = page.waitForEvent('download'); await b.click(); N(`expense ${width}`, (await got).suggestedFilename()); }
});
